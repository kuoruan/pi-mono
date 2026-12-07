/**
 * The GitHub URL interceptor: claims `github.com` URLs and answers them from a
 * local clone when one is available, or from the GitHub API when it is not.
 *
 * A clone is a resource with a lifetime, so this class is where three things
 * meet: *when* to clone (opt-in, size threshold, cache), *what* a clone answers
 * (the `github/views` module), and *whether a directory may be deleted* (the
 * `github/cache` record: same root, same object identity, not a symlink).
 */

import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { FetchResponse } from "#src/catalog/types.ts";

import {
  cacheKey,
  cloneRoot,
  isInsideRoot,
  type CachedClone,
  type OwnedClone,
} from "./github/cache.ts";
import {
  resolveGitHubOptions,
  type GitHubInterceptorOptions,
  type ResolvedGitHubOptions,
} from "./github/options.ts";
import { needsRepoSize, planRoute } from "./github/route.ts";
import { parseGitHubUrl, type GitHubUrlInfo } from "./github/url.ts";
import {
  generateCloneContent,
  MAX_TREE_ENTRIES,
  truncateInlineFile,
  truncateReadme,
} from "./github/views.ts";
import type { InterceptorOpts, UrlInterceptor } from "./types.ts";

export const GITHUB_TOKEN_ENV_VAR = "GITHUB_TOKEN";

const MAX_TREE_OUTPUT_BYTES = 5 * 1024 * 1024;
const MAX_FILE_API_OUTPUT_BYTES = 2 * 1024 * 1024;

/** Constructor input: the options this load resolved for the interceptor. */
export type GitHubInterceptorInit = Omit<GitHubInterceptorOptions, "enabled">;

/** Timeout and output cap for one `gh api` read. */
interface GhApiOptions {
  timeoutMs: number;
  maxBuffer?: number;
}

export class GitHubInterceptor implements UrlInterceptor {
  readonly name = "github";

  private readonly options: ResolvedGitHubOptions;
  private ghAvailable: boolean | null = null;
  private ghHintShown = false;
  private readonly cloneCache = new Map<string, CachedClone>();
  /** Clone work directories this instance created — the only ones it may delete. */
  private readonly owned = new Set<OwnedClone>();
  /** Bumped by `reset()` so waiters can tell their clone predates it. */
  private generation = 0;

  constructor(opts: GitHubInterceptorInit = {}) {
    this.options = resolveGitHubOptions(opts, undefined);
  }

  /**
   * The options this interceptor resolved at construction.
   *
   * @returns The resolved options.
   */
  get resolvedOptions(): ResolvedGitHubOptions {
    return this.options;
  }

  async intercept(url: string, opts: InterceptorOpts): Promise<FetchResponse | null> {
    return this.fetchGitHub(url, opts.signal);
  }

  /**
   * Runs one `gh api` read and returns its trimmed stdout.
   *
   * The single place that decides what a failed `gh` call means for this
   * interceptor: not an error to surface, but "this route is unavailable, fall
   * back" — hence `null`. Cloning is deliberately not built on this: a clone's
   * lifetime is tied to a child's `close`, which `execFile`'s callback does not
   * prove (see `execClone`).
   *
   * @param args - The arguments after `gh api`.
   * @param opts - The timeout, and an optional stdout buffer ceiling.
   * @returns The trimmed stdout, or `null` on any failure.
   */
  private ghApi(args: string[], opts: GhApiOptions): Promise<string | null> {
    return new Promise((resolve) => {
      execFile(
        "gh",
        ["api", ...args],
        { timeout: opts.timeoutMs, ...(opts.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}) },
        (err, stdout) => {
          resolve(err ? null : stdout.trim());
        },
      );
    });
  }

  async checkGhAvailable(): Promise<boolean> {
    if (this.ghAvailable !== null) return this.ghAvailable;
    return new Promise((resolve) => {
      execFile("gh", ["--version"], { timeout: 5000 }, (err) => {
        this.ghAvailable = !err;
        resolve(!err);
      });
    });
  }

  async checkRepoSize(owner: string, repo: string): Promise<number | null> {
    if (!(await this.checkGhAvailable())) return null;
    const stdout = await this.ghApi([`repos/${owner}/${repo}`, "--jq", ".size"], {
      timeoutMs: 10_000,
    });
    if (stdout === null) return null;
    const kb = Number.parseInt(stdout, 10);
    return Number.isNaN(kb) ? null : kb;
  }

  /**
   * Records a clone that has already been started, so later requests share it.
   *
   * @param owner - Repository owner.
   * @param repo - Repository name.
   * @param entry - The local path and the promise that settles it.
   * @param ref - Optional pinned ref.
   */
  seedCloneCache(owner: string, repo: string, entry: CachedClone, ref?: string): void {
    this.cloneCache.set(cacheKey(owner, repo, ref), entry);
  }

  /**
   * Clears the in-memory clone cache and removes every directory this instance
   * created. Also resets the `gh` probe so the next request re-checks.
   *
   * @internal
   */
  reset(): void {
    this.generation += 1;
    for (const record of this.owned) {
      record.retired = true;
      this.releaseOwned(record);
    }
    this.cloneCache.clear();
    this.ghAvailable = null;
    this.ghHintShown = false;
  }

  /**
   * Allocates a unique clone work directory inside the cache root and records it
   * as this instance's own. The name is opaque (`mkdtemp` under a fixed prefix),
   * so no URL can name, adopt or collide with a directory here.
   *
   * @returns The record, or `null` when the directory cannot be created.
   */
  private createOwnedClone(): OwnedClone | null {
    try {
      const root = cloneRoot(this.options.clonePath);
      const dir = mkdtempSync(join(root, "clone-"));
      const stats = lstatSync(dir);
      const record: OwnedClone = {
        dir,
        root,
        identity: {
          dev: stats.dev,
          ino: stats.ino,
          // Some filesystems report no birth time; `null` means "no evidence
          // available", so that axis is skipped rather than failing the check.
          birthtimeMs: stats.birthtimeMs > 0 ? stats.birthtimeMs : null,
        },
        settled: false,
        retired: false,
      };
      this.owned.add(record);
      return record;
    } catch {
      return null;
    }
  }

  /**
   * Releases a retired record once its clone has settled — the only point at
   * which deleting is safe, because the subprocess has exited.
   *
   * @param record - The clone to release.
   */
  private releaseOwned(record: OwnedClone): void {
    if (!record.settled || !record.retired) return;
    this.deleteOwned(record);
  }

  /**
   * Deletes a recorded directory after proving it is still the same object: same
   * root, same filesystem identity, not a symlink. Anything else is left alone.
   *
   * @param record - The clone to delete.
   */
  private deleteOwned(record: OwnedClone): void {
    this.owned.delete(record);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(record.dir);
    } catch {
      return; // already gone
    }
    if (stats.isSymbolicLink()) return;
    if (
      !record.identity ||
      stats.dev !== record.identity.dev ||
      stats.ino !== record.identity.ino ||
      (record.identity.birthtimeMs !== null && stats.birthtimeMs !== record.identity.birthtimeMs)
    ) {
      return; // replaced by something that is not ours
    }
    if (!isInsideRoot(record.root, record.dir)) return;
    try {
      rmSync(record.dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }

  private showGhHint(): void {
    if (!this.ghHintShown) {
      this.ghHintShown = true;
      console.error(
        "[pi-webbox] Install `gh` CLI for better GitHub repo access including private repos.",
      );
    }
  }

  private async getDefaultBranch(owner: string, repo: string): Promise<string | null> {
    if (!(await this.checkGhAvailable())) return null;
    return (
      (await this.ghApi([`repos/${owner}/${repo}`, "--jq", ".default_branch"], {
        timeoutMs: 10_000,
      })) || null
    );
  }

  private async fetchTreeViaApi(owner: string, repo: string, ref: string): Promise<string | null> {
    if (!(await this.checkGhAvailable())) return null;
    const stdout = await this.ghApi(
      [`repos/${owner}/${repo}/git/trees/${ref}?recursive=1`, "--jq", ".tree[].path"],
      { timeoutMs: 15_000, maxBuffer: MAX_TREE_OUTPUT_BYTES },
    );
    if (stdout === null) return null;
    const paths = stdout.split("\n").filter(Boolean);
    if (paths.length === 0) return null;
    const display = paths.slice(0, MAX_TREE_ENTRIES).join("\n");
    return paths.length > MAX_TREE_ENTRIES
      ? `${display}\n... (${paths.length} total entries)`
      : display;
  }

  private async fetchReadmeViaApi(
    owner: string,
    repo: string,
    ref: string,
  ): Promise<string | null> {
    if (!(await this.checkGhAvailable())) return null;
    const stdout = await this.ghApi(
      [`repos/${owner}/${repo}/readme?ref=${ref}`, "--jq", ".content"],
      {
        timeoutMs: 10_000,
      },
    );
    if (!stdout) return null;
    return truncateReadme(Buffer.from(stdout, "base64").toString("utf-8"));
  }

  private async fetchFileViaApi(
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<string | null> {
    if (!(await this.checkGhAvailable())) return null;
    const stdout = await this.ghApi(
      [`repos/${owner}/${repo}/contents/${path}?ref=${ref}`, "--jq", ".content"],
      { timeoutMs: 10_000, maxBuffer: MAX_FILE_API_OUTPUT_BYTES },
    );
    if (!stdout) return null;
    return Buffer.from(stdout, "base64").toString("utf-8");
  }

  /**
   * Renders the requested view from the API instead of a clone.
   *
   * @param _url - The original URL; kept for symmetry with the clone path.
   * @param owner - Repository owner.
   * @param repo - Repository name.
   * @param info - The parsed GitHub URL.
   * @param sizeNote - A leading note explaining why the API route was taken.
   * @returns The view, or `null` when the API cannot answer.
   */
  private async fetchViaApi(
    _url: string,
    owner: string,
    repo: string,
    info: GitHubUrlInfo,
    sizeNote?: string,
  ): Promise<FetchResponse | null> {
    const ref = info.ref || (await this.getDefaultBranch(owner, repo));
    if (!ref) return null;

    const lines: string[] = [];
    if (sizeNote) {
      lines.push(sizeNote);
      lines.push("");
    }

    if (info.type === "blob" && info.path) {
      const content = await this.fetchFileViaApi(owner, repo, info.path, ref);
      if (!content) return null;

      lines.push(`## ${info.path}`);
      lines.push(truncateInlineFile(content));

      const title = `${owner}/${repo} - ${info.path}`;
      return { text: lines.join("\n"), title, contentType: "text/plain" };
    }

    const [tree, readme] = await Promise.all([
      this.fetchTreeViaApi(owner, repo, ref),
      this.fetchReadmeViaApi(owner, repo, ref),
    ]);

    if (!tree && !readme) return null;

    if (tree) {
      lines.push("## Structure");
      lines.push(tree);
      lines.push("");
    }
    if (readme) {
      lines.push("## README.md");
      lines.push(readme);
      lines.push("");
    }
    lines.push(
      "This is an API-only view. Clone the repo or use `read`/`bash` for deeper exploration.",
    );

    const title = info.path ? `${owner}/${repo} - ${info.path}` : `${owner}/${repo}`;
    return { text: lines.join("\n"), title, contentType: "text/plain" };
  }

  /**
   * Runs the clone command and settles only when the child has closed.
   *
   * `execFile`'s callback and the child's `close` are separate events: the
   * callback can arrive while the process is still flushing, and deletion is only
   * safe after `close`. Both must report before this resolves.
   *
   * @param args - Argv, starting with the executable.
   * @param record - The directory the clone writes into.
   * @param timeoutMs - The clone timeout.
   * @param signal - Cancellation; kills the child.
   * @returns The clone directory, or `null` when the clone failed.
   */
  private execClone(
    args: string[],
    record: OwnedClone,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      // `execFile`'s callback and the child's `close` are separate events: the
      // callback can arrive while the process is still flushing. Deletion is
      // only safe after `close`, so the promise waits for both.
      let failed: boolean | null = null;
      let closed = false;
      const settle = (): void => {
        if (failed === null || !closed) return;
        if (failed) {
          record.retired = true; // finalized by cloneRepo's settle path
          resolve(null);
          return;
        }
        resolve(record.dir);
      };

      const child = execFile(args[0], args.slice(1), { timeout: timeoutMs }, (err) => {
        failed = Boolean(err);
        settle();
      });
      // Only `close` proves the process is gone. A callback or an `error`
      // event can arrive while it is still running, so both merely record the
      // outcome; settlement waits for `close`.
      child.on("close", () => {
        closed = true;
        settle();
      });
      child.on("error", () => {
        failed ??= true;
      });
      if (signal) {
        const onAbort = () => child.kill();
        signal.addEventListener("abort", onAbort, { once: true });
        child.on("exit", () => signal.removeEventListener("abort", onAbort));
      }
    });
  }

  /**
   * Clones the repository into its owned directory, preferring `gh` over `git`.
   *
   * @param record - The directory the clone writes into.
   * @param owner - Repository owner.
   * @param repo - Repository name.
   * @param ref - The pinned ref, when the URL named one.
   * @param signal - Cancellation from the request.
   * @returns The clone directory, or `null` when the clone failed.
   */
  private async cloneRepo(
    record: OwnedClone,
    owner: string,
    repo: string,
    ref: string | undefined,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const localPath = record.dir;
    try {
      const timeoutMs = this.options.cloneTimeoutSeconds * 1000;
      const hasGh = await this.checkGhAvailable();

      if (hasGh) {
        const args = [
          "gh",
          "repo",
          "clone",
          `${owner}/${repo}`,
          localPath,
          "--",
          "--depth",
          "1",
          "--single-branch",
        ];
        if (ref) args.push("--branch", ref);
        return await this.execClone(args, record, timeoutMs, signal);
      }

      this.showGhHint();
      const gitUrl = `https://github.com/${owner}/${repo}.git`;
      const args = ["git", "clone", "--depth", "1", "--single-branch"];
      if (ref) args.push("--branch", ref);
      args.push(gitUrl, localPath);
      return await this.execClone(args, record, timeoutMs, signal);
    } finally {
      record.settled = true;
      this.releaseOwned(record);
    }
  }

  /**
   * Serves the view from a clone already in flight, or falls back to the API.
   *
   * @param cached - The in-flight clone.
   * @param url - The original URL.
   * @param owner - Repository owner.
   * @param repo - Repository name.
   * @param info - The parsed GitHub URL.
   * @param signal - Cancellation from the request.
   * @returns The view, or `null` when the request was abandoned.
   */
  private async awaitCachedClone(
    cached: CachedClone,
    url: string,
    owner: string,
    repo: string,
    info: GitHubUrlInfo,
    signal?: AbortSignal,
  ): Promise<FetchResponse | null> {
    if (signal?.aborted) return null;
    const generation = this.generation;
    const result = await cached.clonePromise;
    // reset() invalidated this entry while we waited: its directory is gone,
    // and its content must not be served as if the cache still held it.
    if (this.generation !== generation) return null;
    if (signal?.aborted) return null;
    if (result) return this.cloneResponse(result, owner, repo, info);
    return this.fetchViaApi(url, owner, repo, info);
  }

  /**
   * Renders a settled clone as the response.
   *
   * @param dir - The clone directory.
   * @param owner - Repository owner.
   * @param repo - Repository name.
   * @param info - The parsed GitHub URL.
   * @returns The view.
   */
  private cloneResponse(
    dir: string,
    owner: string,
    repo: string,
    info: GitHubUrlInfo,
  ): FetchResponse {
    const text = generateCloneContent(dir, info);
    const title = info.path ? `${owner}/${repo} - ${info.path}` : `${owner}/${repo}`;
    return { text, title, contentType: "text/plain" };
  }

  /**
   * Decides how to answer a GitHub code URL: cache, API, or clone.
   *
   * @param url - The URL the model asked for.
   * @param signal - Cancellation from the request.
   * @returns The view, or `null` when the interceptor does not handle it.
   */
  private async fetchGitHub(url: string, signal?: AbortSignal): Promise<FetchResponse | null> {
    const info = parseGitHubUrl(url);
    if (!info) return null;
    // Cancellation is checked before every await the routing takes, so an
    // aborted call never spends a resolution or a subprocess out of politeness.
    if (signal?.aborted) return null;

    const { owner, repo } = info;
    const key = cacheKey(owner, repo, info.ref);
    const facts = {
      cached: this.cloneCache.get(key),
      refIsFullSha: info.refIsFullSha,
      maxRepoSizeMB: this.options.maxRepoSizeMB,
    };

    // The one decision, and the only fact it may have to look up first.
    const repoSizeKB = needsRepoSize(facts) ? await this.checkRepoSize(owner, repo) : null;
    if (signal?.aborted) return null;

    const route = planRoute({ ...facts, repoSizeKB });
    switch (route.kind) {
      case "cache":
        return this.awaitCachedClone(route.entry, url, owner, repo, info, signal);
      case "api":
        return this.fetchViaApi(url, owner, repo, info, route.sizeNote);
      case "clone":
        break;
    }

    // A clone may have been started while the size was being fetched: join it
    // rather than cloning the same repository twice.
    const cachedAfterCheck = this.cloneCache.get(key);
    if (cachedAfterCheck) {
      return this.awaitCachedClone(cachedAfterCheck, url, owner, repo, info, signal);
    }

    const record = this.createOwnedClone();
    if (!record) return this.fetchViaApi(url, owner, repo, info);
    const localPath = record.dir;
    const generation = this.generation;
    const clonePromise = this.cloneRepo(record, owner, repo, info.ref, signal);
    const entry = { localPath, clonePromise };
    this.cloneCache.set(key, entry);

    const result = await clonePromise;
    /* c8 ignore next 4 */
    if (this.generation !== generation) {
      // reset() ran while the clone was in flight: its record is retired, and
      // the settle path removed the directory once the subprocess exited.
      return null;
    }
    /* c8 ignore next 4 */
    if (signal?.aborted) {
      if (!result) this.cloneCache.delete(key);
      return null;
    }

    if (!result) {
      // Only evict our own entry: a reset() plus a new clone may own the key now.
      if (this.cloneCache.get(key) === entry) this.cloneCache.delete(key);
      return this.fetchViaApi(url, owner, repo, info);
    }

    return this.cloneResponse(result, owner, repo, info);
  }
}
