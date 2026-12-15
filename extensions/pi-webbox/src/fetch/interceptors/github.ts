/**
 * The GitHub URL interceptor: claims `github.com` URLs and answers them from a
 * local clone when one is available, or from the GitHub API when it is not.
 *
 * A clone is a resource with a lifetime, so this class brings together *when* to
 * clone (opt-in, size threshold, cache), *what* a clone answers (the
 * `github/views` module), and *whether a directory may be deleted* (the
 * `github/cache` record: same root, same object identity, not a symlink).
 */

import { execFile } from "node:child_process";

import type { FetchResponse } from "#src/catalog/types.ts";

import {
  cacheKey,
  createCloneStore,
  type CachedClone,
  type CloneStore,
  type OwnedClone,
} from "./github/cache.ts";
import type { ResolvedGitHubOptions } from "./github/options.ts";
import { needsRepoSize, planRoute } from "./github/route.ts";
import {
  parseGitHubThreadUrl,
  parseGitHubUrl,
  type GitHubThreadUrlInfo,
  type GitHubUrlInfo,
} from "./github/url.ts";
import {
  generateCloneContent,
  MAX_TREE_ENTRIES,
  parseGitHubThreadJson,
  renderGitHubThread,
  truncateInlineFile,
  truncateReadme,
} from "./github/views.ts";
import type { InterceptorOpts, UrlInterceptor } from "./types.ts";

const MAX_TREE_OUTPUT_BYTES = 5 * 1024 * 1024;
const MAX_FILE_API_OUTPUT_BYTES = 2 * 1024 * 1024;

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
  /** The in-flight clones and the directories this instance may delete. */
  private readonly clones: CloneStore;

  /** @param options - The options this load already resolved (`resolveGitHubOptions`). */
  constructor(options: ResolvedGitHubOptions) {
    this.options = options;
    this.clones = createCloneStore(options.clonePath);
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
   * Reads one issue or pull request through `gh api`. Any failed `gh` call
   * returns `null`, leaving the URL to the ordinary provider pipeline.
   *
   * @param owner - Repository owner.
   * @param repo - Repository name.
   * @param info - The parsed issue/pull URL.
   * @param signal - Cancellation from the request.
   * @returns The rendered view, or `null` when unavailable.
   */
  private async fetchThread(
    owner: string,
    repo: string,
    info: GitHubThreadUrlInfo,
    signal?: AbortSignal,
  ): Promise<FetchResponse | null> {
    if (signal?.aborted) return null;
    const issueJson = await this.ghApi([`repos/${owner}/${repo}/issues/${info.number}`], {
      timeoutMs: 10_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    if (issueJson === null || signal?.aborted) return null;
    const commentsJson = await this.ghApi(
      [`repos/${owner}/${repo}/issues/${info.number}/comments?per_page=100`],
      { timeoutMs: 10_000, maxBuffer: 2 * 1024 * 1024 },
    );
    if (commentsJson === null || signal?.aborted) return null;
    const parsed = parseGitHubThreadJson(issueJson, commentsJson);
    if (!parsed) return null;
    const data = { ...parsed, kind: info.kind, number: info.number };
    return {
      text: renderGitHubThread(data),
      title: `${owner}/${repo} #${info.number} — ${data.title}`,
      contentType: "text/plain",
    };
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
  private async ghApi(args: string[], opts: GhApiOptions): Promise<string | null> {
    // `gh` missing makes every route here unavailable: one probe answers for
    // all of them, cached, instead of a failed spawn per call.
    if (!(await this.checkGhAvailable())) return null;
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
   * @param entry - The promise that settles the clone.
   * @param ref - Optional pinned ref.
   */
  seedCloneCache(owner: string, repo: string, entry: CachedClone, ref?: string): void {
    this.clones.set(cacheKey(owner, repo, ref), entry);
  }

  /**
   * Clears the in-memory clone cache and removes every directory this instance
   * created. Also resets the `gh` probe so the next request re-checks.
   *
   * @internal
   */
  reset(): void {
    // The store retires and clears first, so nothing here can be read as still
    // cached while the `gh` probe is being forgotten.
    this.clones.reset();
    this.ghAvailable = null;
    this.ghHintShown = false;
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
    return (
      (await this.ghApi([`repos/${owner}/${repo}`, "--jq", ".default_branch"], {
        timeoutMs: 10_000,
      })) || null
    );
  }

  private async fetchTreeViaApi(owner: string, repo: string, ref: string): Promise<string | null> {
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
    const content = await this.fetchContentViaApi(`readme?ref=${ref}`, owner, repo);
    return content === null ? null : truncateReadme(content);
  }

  /**
   * Reads one file's text through the API. GitHub returns it base64-encoded;
   * an empty answer means the file has no content, which is `null` here.
   *
   * @param endpoint - The repo-relative API endpoint, query included.
   * @param owner - The repository owner.
   * @param repo - The repository name.
   * @param opts - The stdout ceiling, when the answer may be large.
   * @returns The decoded text, or `null` when there is none.
   */
  private async fetchContentViaApi(
    endpoint: string,
    owner: string,
    repo: string,
    opts: Pick<GhApiOptions, "maxBuffer"> = {},
  ): Promise<string | null> {
    const stdout = await this.ghApi([`repos/${owner}/${repo}/${endpoint}`, "--jq", ".content"], {
      timeoutMs: 10_000,
      ...opts,
    });
    if (!stdout) return null;
    return Buffer.from(stdout, "base64").toString("utf-8");
  }

  /**
   * Renders the requested view from the API instead of a clone.
   *
   * @param owner - Repository owner.
   * @param repo - Repository name.
   * @param info - The parsed GitHub URL.
   * @param sizeNote - A leading note explaining why the API route was taken.
   * @returns The view, or `null` when the API cannot answer.
   */
  private async fetchViaApi(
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
      const content = await this.fetchContentViaApi(
        `contents/${info.path}?ref=${ref}`,
        owner,
        repo,
        { maxBuffer: MAX_FILE_API_OUTPUT_BYTES },
      );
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
   * safe after `close`. Every signal must report before this resolves.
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
      let failed: boolean | null = null;
      let closed = false;
      const settle = (): void => {
        if (failed === null || !closed) return;
        if (failed) {
          // Retired here, released by `cloneRepo`'s settle once the subprocess
          // has been seen closing.
          this.clones.retire(record);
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
      // event can arrive while it is still running, so each merely records the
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
      if (await this.checkGhAvailable()) {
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
      const args = ["git", "clone", "--depth", "1", "--single-branch"];
      if (ref) args.push("--branch", ref);
      args.push(`https://github.com/${owner}/${repo}.git`, localPath);
      return await this.execClone(args, record, timeoutMs, signal);
    } finally {
      this.clones.settle(record);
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
    const generation = this.clones.generation;
    const result = await cached.clonePromise;
    // reset() invalidated this entry while we waited: its directory is gone,
    // and its content must not be served as if the cache still held it.
    if (this.clones.generation !== generation) return null;
    if (signal?.aborted) return null;
    if (result) return this.cloneResponse(result, owner, repo, info);
    return this.fetchViaApi(owner, repo, info);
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
    if (!info) {
      const thread = parseGitHubThreadUrl(url);
      if (!thread) return null;
      if (signal?.aborted) return null;
      return this.fetchThread(thread.owner, thread.repo, thread, signal);
    }
    // Cancellation is checked before every await the routing takes, so an
    // aborted call never spends a resolution or a subprocess out of politeness.
    if (signal?.aborted) return null;

    const { owner, repo } = info;
    const key = cacheKey(owner, repo, info.ref);
    const facts = {
      cached: this.clones.get(key),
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
        return this.fetchViaApi(owner, repo, info, route.sizeNote);
      case "clone":
        break;
    }

    // A clone may have been started while the size was being fetched: join it
    // rather than cloning the same repository twice.
    const cachedAfterCheck = this.clones.get(key);
    if (cachedAfterCheck) {
      return this.awaitCachedClone(cachedAfterCheck, url, owner, repo, info, signal);
    }

    const record = this.clones.acquire();
    if (!record) return this.fetchViaApi(owner, repo, info);
    const generation = this.clones.generation;
    const clonePromise = this.cloneRepo(record, owner, repo, info.ref, signal);
    const entry = { clonePromise };
    this.clones.set(key, entry);

    const result = await clonePromise;
    /* c8 ignore next 4 */
    if (this.clones.generation !== generation) {
      // reset() ran while the clone was in flight: its record is retired, and
      // the settle path removed the directory once the subprocess exited.
      return null;
    }
    /* c8 ignore next 4 */
    if (signal?.aborted) {
      if (!result) this.clones.remove(key);
      return null;
    }

    if (!result) {
      // Only evict our own entry: a reset() plus a new clone may own the key now.
      this.clones.evict(key, entry);
      return this.fetchViaApi(owner, repo, info);
    }

    return this.cloneResponse(result, owner, repo, info);
  }
}
