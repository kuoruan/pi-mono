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

/** Timeout, output cap and cancellation for one `gh api` read. */
interface GhApiOptions {
  timeoutMs: number;
  maxBuffer?: number;
  signal?: AbortSignal;
}

function encodeGitHubPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function encodeGitHubRef(ref: string): string {
  return encodeURIComponent(ref);
}

/** Everything needed to render one API fallback view. */
interface ApiViewContext {
  owner: string;
  repo: string;
  info: GitHubUrlInfo;
  ref: string;
  sizeNote?: string;
  signal?: AbortSignal;
}

/** Inputs for resolving a GitHub URL through the API instead of a clone. */
interface FetchViaApiOptions {
  owner: string;
  repo: string;
  info: GitHubUrlInfo;
  sizeNote?: string;
  signal?: AbortSignal;
}

interface CloneRepoOptions {
  record: OwnedClone;
  owner: string;
  repo: string;
  ref: string | undefined;
  signal?: AbortSignal;
}

interface AwaitCachedCloneOptions {
  cached: CachedClone;
  owner: string;
  repo: string;
  info: GitHubUrlInfo;
  signal?: AbortSignal;
}

interface CloneRequestOptions {
  key: string;
  owner: string;
  repo: string;
  info: GitHubUrlInfo;
  signal?: AbortSignal;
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

  intercept(url: string, opts: InterceptorOpts): Promise<FetchResponse | null> {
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
      signal,
    });
    if (issueJson === null || signal?.aborted) return null;
    const commentsJson = await this.ghApi(
      [`repos/${owner}/${repo}/issues/${info.number}/comments?per_page=100`],
      { timeoutMs: 10_000, maxBuffer: 2 * 1024 * 1024, signal },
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
    if (opts.signal?.aborted) return null;
    // `gh` missing makes every route here unavailable: one probe answers for
    // all of them, cached, instead of a failed spawn per call.
    if (!(await this.checkGhAvailable(opts.signal))) return null;
    if (opts.signal?.aborted) return null;
    return new Promise((resolve) => {
      execFile(
        "gh",
        ["api", ...args],
        {
          timeout: opts.timeoutMs,
          ...(opts.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}),
          ...(opts.signal ? { signal: opts.signal } : {}),
        },
        (err, stdout) => {
          resolve(err ? null : stdout.trim());
        },
      );
    });
  }

  async checkGhAvailable(signal?: AbortSignal): Promise<boolean> {
    if (this.ghAvailable !== null) return this.ghAvailable;
    if (signal?.aborted) return false;
    return new Promise((resolve) => {
      execFile("gh", ["--version"], { timeout: 5000, ...(signal ? { signal } : {}) }, (err) => {
        if (signal?.aborted) {
          resolve(false);
          return;
        }
        this.ghAvailable = !err;
        resolve(!err);
      });
    });
  }

  async readRepoSizeKB(owner: string, repo: string, signal?: AbortSignal): Promise<number | null> {
    const stdout = await this.ghApi([`repos/${owner}/${repo}`, "--jq", ".size"], {
      timeoutMs: 10_000,
      signal,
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

  private async getDefaultBranch(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    return (
      (await this.ghApi([`repos/${owner}/${repo}`, "--jq", ".default_branch"], {
        timeoutMs: 10_000,
        signal,
      })) || null
    );
  }

  private async fetchTreeViaApi(
    owner: string,
    repo: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const stdout = await this.ghApi(
      [
        `repos/${owner}/${repo}/git/trees/${encodeGitHubRef(ref)}?recursive=1`,
        "--jq",
        ".tree[].path",
      ],
      { timeoutMs: 15_000, maxBuffer: MAX_TREE_OUTPUT_BYTES, signal },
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
    signal?: AbortSignal,
  ): Promise<string | null> {
    const content = await this.fetchContentViaApi(
      `readme?ref=${encodeGitHubRef(ref)}`,
      owner,
      repo,
      { signal },
    );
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
    opts: Pick<GhApiOptions, "maxBuffer" | "signal"> = {},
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
   * @param options - Repository, parsed GitHub URL, size note and cancellation.
   * @returns The view, or `null` when the API cannot answer.
   */
  private async fetchViaApi(options: FetchViaApiOptions): Promise<FetchResponse | null> {
    const { owner, repo, info, sizeNote, signal } = options;
    const ref = info.ref || (await this.getDefaultBranch(owner, repo, signal));
    if (!ref) return null;
    const ctx: ApiViewContext = { owner, repo, info, ref, sizeNote, signal };
    if (info.type === "blob" && info.path) {
      return this.fetchBlobViaApi(ctx, info.path);
    }
    return this.fetchRepoViaApi(ctx);
  }

  private async fetchBlobViaApi(
    ctx: ApiViewContext,
    filePath: string,
  ): Promise<FetchResponse | null> {
    const { owner, repo, ref, signal } = ctx;
    const content = await this.fetchContentViaApi(
      `contents/${encodeGitHubPath(filePath)}?ref=${encodeGitHubRef(ref)}`,
      owner,
      repo,
      {
        maxBuffer: MAX_FILE_API_OUTPUT_BYTES,
        signal,
      },
    );
    if (!content) return null;

    const lines = leadingLines(ctx.sizeNote, `## ${filePath}`, truncateInlineFile(content));
    const title = `${owner}/${repo} - ${filePath}`;
    return { text: lines.join("\n"), title, contentType: "text/plain" };
  }

  private async fetchRepoViaApi(ctx: ApiViewContext): Promise<FetchResponse | null> {
    const { owner, repo, info, ref, signal } = ctx;
    const [tree, readme] = await Promise.all([
      this.fetchTreeViaApi(owner, repo, ref, signal),
      this.fetchReadmeViaApi(owner, repo, ref, signal),
    ]);
    if (!tree && !readme) return null;

    const lines = leadingLines(ctx.sizeNote);
    if (tree) lines.push("## Structure", tree, "");
    if (readme) lines.push("## README.md", readme, "");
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
    if (signal?.aborted) {
      this.clones.retire(record);
      return Promise.resolve(null);
    }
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
   * @param opts - The clone record, repository, pinned ref, and cancellation.
   * @returns The clone directory, or `null` when the clone failed.
   */
  private async cloneRepo(opts: CloneRepoOptions): Promise<string | null> {
    const { record, owner, repo, ref, signal } = opts;
    const localPath = record.dir;
    try {
      const timeoutMs = this.options.cloneTimeoutMs;
      if (signal?.aborted) {
        this.clones.retire(record);
        return null;
      }
      const ghAvailable = await this.checkGhAvailable(signal);
      if (signal?.aborted) {
        this.clones.retire(record);
        return null;
      }
      if (ghAvailable) {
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
      if (signal?.aborted) {
        this.clones.retire(record);
        return null;
      }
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
   * @param opts - The in-flight clone, repository, parsed URL, and cancellation.
   * @returns The view, or `null` when the request was abandoned.
   */
  private async awaitCachedClone(opts: AwaitCachedCloneOptions): Promise<FetchResponse | null> {
    const { cached, owner, repo, info, signal } = opts;
    if (signal?.aborted) return null;
    const generation = this.clones.generation;
    const result = await cached.clonePromise;
    // reset() invalidated this entry while we waited: its directory is gone,
    // and its content must not be served as if the cache still held it.
    if (this.clones.generation !== generation) return null;
    if (signal?.aborted) return null;
    if (result) return this.cloneResponse(result, owner, repo, info);
    return this.fetchViaApi({ owner, repo, info, signal });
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
    if (!info) return this.fetchThreadUrl(url, signal);
    // Cancellation is checked before every await the routing takes, so an
    // aborted call never spends a resolution or a subprocess out of politeness.
    if (signal?.aborted) return null;

    const { owner, repo } = info;
    const key = cacheKey(owner, repo, info.ref);
    const facts = {
      cached: this.clones.get(key),
      refIsFullSha: info.refIsFullSha,
      maxRepoSizeBytes: this.options.maxRepoSizeBytes,
    };

    // The one decision, and the only fact it may have to look up first.
    const repoSizeKB = needsRepoSize(facts) ? await this.readRepoSizeKB(owner, repo, signal) : null;
    if (signal?.aborted) return null;

    const route = planRoute({ ...facts, repoSizeKB });
    if (route.kind === "cache") {
      return this.awaitCachedClone({ cached: route.entry, owner, repo, info, signal });
    }
    if (route.kind === "api") {
      return this.fetchViaApi({ owner, repo, info, sizeNote: route.sizeNote, signal });
    }
    return this.cloneAndRespond({ key, owner, repo, info, signal });
  }

  private async fetchThreadUrl(url: string, signal?: AbortSignal): Promise<FetchResponse | null> {
    const thread = parseGitHubThreadUrl(url);
    if (!thread) return null;
    if (signal?.aborted) return null;
    return this.fetchThread(thread.owner, thread.repo, thread, signal);
  }

  private async cloneAndRespond(opts: CloneRequestOptions): Promise<FetchResponse | null> {
    const { key, owner, repo, info, signal } = opts;
    // A clone may have been started while the size was being fetched: join it
    // rather than cloning the same repository twice.
    const cachedAfterCheck = this.clones.get(key);
    if (cachedAfterCheck) {
      return this.awaitCachedClone({ cached: cachedAfterCheck, owner, repo, info, signal });
    }

    const record = this.clones.acquire();
    if (!record) return this.fetchViaApi({ owner, repo, info, signal });
    const generation = this.clones.generation;
    const clonePromise = this.cloneRepo({ record, owner, repo, ref: info.ref, signal });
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
      return this.fetchViaApi({ owner, repo, info, signal });
    }

    return this.cloneResponse(result, owner, repo, info);
  }
}

/**
 * Starts a view's line list, optionally with a leading note and blank line.
 *
 * @param sizeNote - A leading note explaining why the API route was taken.
 * @param initial - Lines that follow the optional note.
 * @returns The lines to continue building on.
 */
function leadingLines(sizeNote?: string, ...initial: string[]): string[] {
  return sizeNote ? [sizeNote, "", ...initial] : initial;
}
