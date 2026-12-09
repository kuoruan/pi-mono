/**
 * Unit tests for src/fetch/interceptors/github.ts
 *
 * Covers all pure/sync logic and null-return paths that don't require real
 * execFile/gh CLI calls:
 *
 * - ParseGitHubUrl (all branches)
 * - ResolveGitHubOptions (resolution matrix)
 * - GitHubInterceptor.intercept null-return paths (NON_CODE_SEGMENTS, aborted, SHA, clone fails)
 * - GenerateCloneContent (root/tree/blob/binary via temp dir + seedCloneCache)
 * - FetchViaApi paths via mocked gh
 *
 * ExecFile is mocked so no real network or gh CLI calls occur.
 */

import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GITHUB_TOKEN_ENV_VAR } from "#src/constants.ts";
import { DEFAULTS, resolveGitHubOptions } from "#src/fetch/interceptors/github/options.ts";
import { parseGitHubUrl } from "#src/fetch/interceptors/github/url.ts";

import { createExecFileFake, type FakeExecFile } from "./github-fake.ts";

// ---------------------------------------------------------------------------
// Mock node:child_process — controls checkGhAvailable + all gh/git calls
// ---------------------------------------------------------------------------

const mockExecFile = vi.fn<(...args: unknown[]) => unknown>();

// One fake `execFile` per the shared child-process protocol (./github-fake.ts):
// whatever this mock answers through the callback, the fake's default child
// closes one microtask later; a mock that returns its own child (`on`-able) is
// timed by hand instead — that is how a test holds `close` past the callback.
const gh = createExecFileFake((file, args, callback) => mockExecFile(file, args, callback));

// The factory cannot touch `gh` yet (it runs while this file's imports are
// being hoisted), so it defers to it per call.
vi.mock("node:child_process", () => ({
  execFile: (...args: Parameters<FakeExecFile["execFile"]>) => gh.execFile(...args),
}));

function makeGhUnavailable() {
  mockExecFile.mockImplementation((...args: unknown[]) => {
    const cb = args[args.length - 1] as (err: Error | null) => void;
    cb(new Error("gh: not found"));
  });
}

function makeGhAvailableApisFail() {
  mockExecFile.mockImplementation((...args: unknown[]) => {
    const cmdArgs = args[1] as string[];
    const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
    if (cmdArgs[0] === "--version") {
      cb(null, "gh version 2.0.0");
    } else {
      cb(new Error("not found"), "");
    }
  });
}

/**
 * How many times `gh --version` (the availability probe) was executed.
 *
 * @returns The probe call count.
 */
function versionProbes(): number {
  return mockExecFile.mock.calls.filter((args) => (args[1] as string[])[0] === "--version").length;
}

// ---------------------------------------------------------------------------
// Module under test. Imported dynamically: the mock factory defers to `gh`, which
// is only assigned below, so a static import would evaluate the module first.
// ---------------------------------------------------------------------------

const { GitHubInterceptor } = await import("#src/fetch/interceptors/github.ts");

/**
 * Per-test clone root. Without one, every clone test would write into the
 * production default (`/tmp/pi-github-repos`) and leave its directories behind.
 */
let defaultCloneRoot: string;

beforeEach(() => {
  defaultCloneRoot = mkdtempSync(join(tmpdir(), "pi-webbox-test-clones-"));
});

afterEach(() => {
  rmSync(defaultCloneRoot, { recursive: true, force: true });
});

// Default factory: returns a fresh interceptor with default thresholds.
// Tests construct their own seeded cache when they need to inject clone results.
function make(
  opts: {
    maxRepoSizeMB?: number;
    cloneTimeoutSeconds?: number;
    clonePath?: string;
  } = {},
): InstanceType<typeof GitHubInterceptor> {
  return new GitHubInterceptor({ ...DEFAULTS, clonePath: defaultCloneRoot, ...opts });
}

// ---------------------------------------------------------------------------
// parseGitHubUrl
// ---------------------------------------------------------------------------

describe("parseGitHubUrl", () => {
  it("returns null for non-GitHub URLs", () => {
    expect(parseGitHubUrl("https://example.com/foo")).toBeNull();
    expect(parseGitHubUrl("https://gitlab.com/owner/repo")).toBeNull();
  });

  it("returns null for invalid URLs", () => {
    expect(parseGitHubUrl("not a url")).toBeNull();
    expect(parseGitHubUrl("")).toBeNull();
  });

  it("returns null when path has fewer than 2 segments", () => {
    expect(parseGitHubUrl("https://github.com/")).toBeNull();
    expect(parseGitHubUrl("https://github.com/owner")).toBeNull();
  });

  it("parses a root repo URL", () => {
    const info = parseGitHubUrl("https://github.com/owner/repo");
    expect(info).toEqual({ owner: "owner", repo: "repo", refIsFullSha: false, type: "root" });
  });

  it("strips .git suffix from repo name", () => {
    expect(parseGitHubUrl("https://github.com/owner/repo.git")?.repo).toBe("repo");
  });

  it("handles www.github.com hostname", () => {
    expect(parseGitHubUrl("https://www.github.com/owner/repo")?.type).toBe("root");
  });

  it.each([
    "issues",
    "pull",
    "pulls",
    "discussions",
    "releases",
    "wiki",
    "actions",
    "settings",
    "security",
    "commits",
    "tags",
    "branches",
  ])("returns null for NON_CODE_SEGMENT: %s", (segment) => {
    expect(parseGitHubUrl(`https://github.com/owner/repo/${segment}`)).toBeNull();
  });

  it("returns null when action is not blob or tree", () => {
    expect(parseGitHubUrl("https://github.com/owner/repo/compare/main...feat")).toBeNull();
  });

  it("returns null when blob/tree has no ref segment", () => {
    expect(parseGitHubUrl("https://github.com/owner/repo/blob")).toBeNull();
  });

  it("parses a blob URL", () => {
    const info = parseGitHubUrl("https://github.com/owner/repo/blob/main/src/file.ts");
    expect(info).toMatchObject({
      owner: "owner",
      repo: "repo",
      ref: "main",
      type: "blob",
      path: "src/file.ts",
      refIsFullSha: false,
    });
  });

  it("detects full-SHA ref", () => {
    const sha = "a".repeat(40);
    const info = parseGitHubUrl(`https://github.com/owner/repo/blob/${sha}/file.ts`);
    expect(info?.refIsFullSha).toBe(true);
    expect(info?.ref).toBe(sha);
  });

  it("parses a tree URL with path", () => {
    const info = parseGitHubUrl("https://github.com/owner/repo/tree/main/src");
    expect(info).toMatchObject({ type: "tree", ref: "main", path: "src" });
  });

  it("parses a tree URL with empty path (repo root tree)", () => {
    const info = parseGitHubUrl("https://github.com/owner/repo/tree/main");
    expect(info?.path).toBe("");
    expect(info?.type).toBe("tree");
  });

  it("decodes percent-encoded path segments", () => {
    const info = parseGitHubUrl(
      "https://github.com/owner/repo/blob/main/path%20with%20spaces/file.ts",
    );
    expect(info?.path).toBe("path with spaces/file.ts");
  });
});

// ---------------------------------------------------------------------------
// resolveGitHubOptions — opt-in resolution matrix
// ---------------------------------------------------------------------------

describe("resolveGitHubOptions", () => {
  it("absent user config + no consumer default → disabled", () => {
    expect(resolveGitHubOptions(undefined, undefined)).toEqual(DEFAULTS);
  });

  it("absent user config + consumer:true → enabled with defaults", () => {
    expect(resolveGitHubOptions(undefined, true)).toEqual({ ...DEFAULTS, enabled: true });
  });

  it("absent user config + consumer:false → disabled", () => {
    expect(resolveGitHubOptions(undefined, false)).toEqual(DEFAULTS);
  });

  it("user:false beats consumer:true → disabled (explicit user override wins)", () => {
    expect(resolveGitHubOptions(false, true)).toEqual({ ...DEFAULTS, enabled: false });
  });

  it("user:true beats consumer:false → enabled", () => {
    expect(resolveGitHubOptions(true, false)).toEqual({ ...DEFAULTS, enabled: true });
  });

  it("user object form implies opt-in regardless of consumer default", () => {
    const r = resolveGitHubOptions({ maxRepoSizeMB: 1000 }, false);
    expect(r.enabled).toBe(true);
    expect(r.maxRepoSizeMB).toBe(1000);
    expect(r.cloneTimeoutSeconds).toBe(DEFAULTS.cloneTimeoutSeconds);
    expect(r.clonePath).toBe(DEFAULTS.clonePath);
  });

  it('user object with explicit "enabled": false honors it', () => {
    const r = resolveGitHubOptions({ enabled: false, maxRepoSizeMB: 1000 }, true);
    expect(r.enabled).toBe(false);
    expect(r.maxRepoSizeMB).toBe(1000);
  });

  it("user object overrides every default field", () => {
    const r = resolveGitHubOptions(
      { maxRepoSizeMB: 1, cloneTimeoutSeconds: 2, clonePath: "/x" },
      undefined,
    );
    expect(r).toEqual({ enabled: true, maxRepoSizeMB: 1, cloneTimeoutSeconds: 2, clonePath: "/x" });
  });
});

// ---------------------------------------------------------------------------
// GITHUB_TOKEN_ENV_VAR
// ---------------------------------------------------------------------------

describe("GITHUB_TOKEN_ENV_VAR", () => {
  it("is GITHUB_TOKEN", () => {
    expect(GITHUB_TOKEN_ENV_VAR).toBe("GITHUB_TOKEN");
  });
});

// ---------------------------------------------------------------------------
// intercept — fast null-return paths
// ---------------------------------------------------------------------------

describe("intercept — fast null returns", () => {
  beforeEach(makeGhUnavailable);

  it("returns null for non-GitHub URL", async () => {
    expect(await make().intercept("https://example.com", { format: "text" })).toBeNull();
  });

  it("returns null for NON_CODE_SEGMENTS URLs", async () => {
    const i = make();
    expect(
      await i.intercept("https://github.com/owner/repo/issues", { format: "text" }),
    ).toBeNull();
    expect(await i.intercept("https://github.com/owner/repo/pulls", { format: "text" })).toBeNull();
    expect(
      await i.intercept("https://github.com/owner/repo/actions", { format: "text" }),
    ).toBeNull();
  });

  it("returns null when signal is already aborted", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    expect(
      await make().intercept("https://github.com/owner/repo", {
        format: "text",
        signal: ctrl.signal,
      }),
    ).toBeNull();
  });

  it("returns null for full-SHA ref (gh unavailable → API path → getDefaultBranch null)", async () => {
    const sha = "a".repeat(40);
    expect(
      await make().intercept(`https://github.com/owner/repo/blob/${sha}/file.ts`, {
        format: "text",
      }),
    ).toBeNull();
  });

  it("returns null for root URL when gh unavailable and git clone fails", async () => {
    expect(await make().intercept("https://github.com/owner/repo", { format: "text" })).toBeNull();
  });

  it("returns null for blob URL when no gh and no clone", async () => {
    expect(
      await make().intercept("https://github.com/owner/repo/blob/main/file.ts", { format: "text" }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// intercept — with gh available but all API calls fail
// ---------------------------------------------------------------------------

describe("intercept — gh available, API returns null", () => {
  beforeEach(makeGhAvailableApisFail);

  it("returns null for root URL (size=null, clone fails, API=null)", async () => {
    expect(await make().intercept("https://github.com/owner/repo", { format: "text" })).toBeNull();
  });

  it("returns null for blob URL (clone fails, API=null)", async () => {
    expect(
      await make().intercept("https://github.com/owner/repo/blob/main/file.ts", { format: "text" }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// reset() — clears cache + ghAvailable
// ---------------------------------------------------------------------------

describe("reset()", () => {
  it("can be called on an empty cache without throwing", () => {
    const i = make();
    expect(() => i.reset()).not.toThrow();
    expect(() => i.reset()).not.toThrow();
  });

  it("resets ghAvailable so checkGhAvailable re-probes on next call", async () => {
    const i = make();
    makeGhUnavailable();
    expect(await i.checkGhAvailable()).toBe(false);

    i.reset();
    makeGhAvailableApisFail();
    expect(await i.checkGhAvailable()).toBe(true);

    // Two probes, not one: the cached verdict really was dropped.
    expect(versionProbes()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// generateCloneContent — via seedCloneCache + temp directory fixtures
// ---------------------------------------------------------------------------

describe("generateCloneContent — via clone cache injection", () => {
  let tempDir: string;

  beforeEach(() => {
    makeGhUnavailable();
    tempDir = mkdtempSync(join(tmpdir(), "pi-webbox-gh-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("root: returns file tree + README", async () => {
    writeFileSync(join(tempDir, "README.md"), "# My Repo\nHello world.");
    writeFileSync(join(tempDir, "index.ts"), "export const x = 1;");
    mkdirSync(join(tempDir, "src"));
    writeFileSync(join(tempDir, "src", "main.ts"), "");

    const i = make();
    i.seedCloneCache("owner", "repo", {
      localPath: tempDir,
      clonePromise: Promise.resolve(tempDir),
    });

    const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("Repository cloned to:");
    expect(r!.text).toContain("## Structure");
    expect(r!.text).toContain("index.ts");
    expect(r!.text).toContain("src/");
    expect(r!.text).toContain("## README.md");
    expect(r!.text).toContain("My Repo");
    expect(r!.title).toBe("owner/repo");
    expect(r!.contentType).toBe("text/plain");
  });

  it("root: works without a README", async () => {
    writeFileSync(join(tempDir, "index.ts"), "");
    const i = make();
    i.seedCloneCache("owner", "repo", {
      localPath: tempDir,
      clonePromise: Promise.resolve(tempDir),
    });

    const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("## Structure");
    expect(r!.text).not.toContain("## README.md");
  });

  it("root: truncates README at 8K chars", async () => {
    writeFileSync(join(tempDir, "README.md"), "x".repeat(9000));
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      undefined,
    );

    const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
    expect(r!.text).toContain("[README truncated at 8K chars]");
  });

  it("blob: handles unreadable file (readFileSync catch path) via chmod 000", async () => {
    writeFileSync(join(tempDir, "unreadable.ts"), "const x = 1;");
    chmodSync(join(tempDir, "unreadable.ts"), 0o000);
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      { localPath: tempDir, clonePromise: Promise.resolve(tempDir) },
      "main",
    );
    try {
      const r = await i.intercept("https://github.com/owner/repo/blob/main/unreadable.ts", {
        format: "text",
      });
      expect(r).not.toBeNull();
      expect(typeof r!.text).toBe("string");
    } finally {
      try {
        chmodSync(join(tempDir, "unreadable.ts"), 0o644);
      } catch {
        /* ignore */
      }
    }
  });

  it("buildTree truncation at MAX_TREE_ENTRIES (>200 files)", async () => {
    for (let i = 0; i < 201; i++) {
      writeFileSync(join(tempDir, `file${i.toString().padStart(3, "0")}.ts`), "");
    }
    const interceptor = make();
    interceptor.seedCloneCache("owner", "repo", {
      localPath: tempDir,
      clonePromise: Promise.resolve(tempDir),
    });
    const r = await interceptor.intercept("https://github.com/owner/repo", { format: "text" });
    expect(r!.text).toContain("truncated at 200 entries");
  });

  it("root: formatFileSize shows bytes for tiny files and KB for medium files", async () => {
    mkdirSync(join(tempDir, "subdir"));
    writeFileSync(join(tempDir, "subdir", "tiny.ts"), "x");
    writeFileSync(join(tempDir, "subdir", "medium.ts"), "x".repeat(2048));
    writeFileSync(join(tempDir, "subdir", "large.ts"), "x".repeat(1_100_000));
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "v",
    );

    const r = await i.intercept("https://github.com/owner/repo/tree/v/subdir", { format: "text" });
    expect(r).not.toBeNull();
    // The host's own formatter: bytes, then KB, then MB, no space before the unit.
    expect(r!.text).toContain("tiny.ts  (1B)");
    expect(r!.text).toContain("medium.ts  (2.0KB)");
    expect(r!.text).toContain("large.ts  (1.0MB)");
  });

  it("root: buildTree marks outside-repo symlink as skipped", async () => {
    writeFileSync(join(tempDir, "normal.ts"), "");
    try {
      symlinkSync("/tmp", join(tempDir, "escape-link"));
    } catch {
      /* skip if symlink creation fails */
    }
    const i = make();
    i.seedCloneCache("owner", "repo", {
      localPath: tempDir,
      clonePromise: Promise.resolve(tempDir),
    });
    const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("normal.ts");
    expect(r!.text).toContain("outside repo skipped");
  });

  it("root: skips NOISE_DIRS in tree output", async () => {
    mkdirSync(join(tempDir, "node_modules"));
    writeFileSync(join(tempDir, "node_modules", "pkg.js"), "");
    writeFileSync(join(tempDir, "index.ts"), "");
    const i = make();
    i.seedCloneCache("owner", "repo", {
      localPath: tempDir,
      clonePromise: Promise.resolve(tempDir),
    });

    const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
    expect(r!.text).toContain("node_modules/  [skipped]");
    expect(r!.text).not.toContain("pkg.js");
  });

  it("blob: returns file content", async () => {
    writeFileSync(join(tempDir, "file.ts"), "export const answer = 42;");
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/blob/main/file.ts", {
      format: "text",
    });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("## file.ts");
    expect(r!.text).toContain("export const answer = 42;");
    expect(r!.title).toBe("owner/repo - file.ts");
  });

  it("blob: returns binary message for known binary extension (.png)", async () => {
    writeFileSync(join(tempDir, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/blob/main/image.png", {
      format: "text",
    });
    expect(r!.text).toContain("Binary file");
    expect(r!.text).toContain("png");
  });

  it("blob: returns binary message for file with null bytes", async () => {
    writeFileSync(join(tempDir, "data.bin"), Buffer.alloc(16));
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/blob/main/data.bin", {
      format: "text",
    });
    expect(r!.text).toContain("Binary file");
  });

  it("blob: falls back to repo root when file not found in clone", async () => {
    writeFileSync(join(tempDir, "README.md"), "# Repo");
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/blob/main/missing.ts", {
      format: "text",
    });
    expect(r!.text).toContain("not found in clone");
    expect(r!.text).toContain("## Structure");
  });

  it("blob: shows dir listing when path points to a directory", async () => {
    mkdirSync(join(tempDir, "mydir"));
    writeFileSync(join(tempDir, "mydir", "file.ts"), "");
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/blob/main/mydir", {
      format: "text",
    });
    expect(r!.text).toContain("file.ts");
  });

  it("blob: truncates large files at 100K chars", async () => {
    writeFileSync(join(tempDir, "big.ts"), "x".repeat(110_000));
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/blob/main/big.ts", {
      format: "text",
    });
    expect(r!.text).toContain("[File truncated at 100K chars");
  });

  it("tree: returns directory listing for existing subdir", async () => {
    mkdirSync(join(tempDir, "src"));
    writeFileSync(join(tempDir, "src", "a.ts"), "");
    writeFileSync(join(tempDir, "src", "b.ts"), "");
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/tree/main/src", { format: "text" });
    expect(r!.text).toContain("## src");
    expect(r!.text).toContain("a.ts");
    expect(r!.text).toContain("b.ts");
  });

  it("tree: falls back to repo root when subdir not found", async () => {
    writeFileSync(join(tempDir, "index.ts"), "");
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/tree/main/missing-dir", {
      format: "text",
    });
    expect(r!.text).toContain("not found in clone");
    expect(r!.text).toContain("## Structure");
  });

  it("tree: handles empty path (root tree URL)", async () => {
    writeFileSync(join(tempDir, "index.ts"), "");
    const i = make();
    i.seedCloneCache(
      "owner",
      "repo",
      {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      },
      "main",
    );

    const r = await i.intercept("https://github.com/owner/repo/tree/main", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("index.ts");
  });

  it("falls back to fetchViaApi when clonePromise resolves null (gh unavailable → null)", async () => {
    const i = make();
    i.seedCloneCache("owner", "repo", { localPath: tempDir, clonePromise: Promise.resolve(null) });
    const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// fetchViaApi paths — via gh mock returning real API responses
// ---------------------------------------------------------------------------

function makeGhApiMock(responses: Record<string, string>) {
  mockExecFile.mockImplementation((...args: unknown[]) => {
    const cmdArgs = args[1] as string[];
    const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
    if (cmdArgs[0] === "--version") {
      cb(null, "gh version 2.0.0");
      return;
    }
    if (cmdArgs[0] !== "api") {
      cb(new Error("unexpected command"), "");
      return;
    }
    const apiPath = cmdArgs[1] as string;
    const jqFilter = cmdArgs[3] as string | undefined;
    const routeKey = `${apiPath}|${jqFilter ?? ""}`;
    const key = Object.keys(responses).find((k) => routeKey.includes(k));
    if (key) {
      cb(null, responses[key]);
    } else {
      cb(new Error("not found"), "");
    }
  });
}

describe("fetchViaApi paths (gh mocked to return API responses)", () => {
  it("fetches a blob file via API (getDefaultBranch + fetchFileViaApi)", async () => {
    const fileContentB64 = Buffer.from("export const x = 1;\n").toString("base64");
    makeGhApiMock({ ".default_branch": "main", ".content": fileContentB64 });

    const r = await make().intercept("https://github.com/owner/repo/blob/main/src/file.ts", {
      format: "text",
    });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("export const x = 1;");
    expect(r!.title).toBe("owner/repo - src/file.ts");
  });

  it("fetches repo root via API (getDefaultBranch + fetchTreeViaApi + fetchReadmeViaApi)", async () => {
    const readmeB64 = Buffer.from("# Hello World").toString("base64");
    makeGhApiMock({
      ".default_branch": "main",
      ".tree[].path": "src/index.ts\nREADME.md",
      "repos/owner/repo/readme": readmeB64,
    });

    const r = await make().intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("## Structure");
    expect(r!.text).toContain("src/index.ts");
    expect(r!.text).toContain("## README.md");
    expect(r!.text).toContain("Hello World");
  });

  it("returns tree-only view when readme API call fails", async () => {
    makeGhApiMock({
      ".default_branch": "main",
      ".tree[].path": "index.ts\nlib.ts",
    });

    const r = await make().intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("## Structure");
    expect(r!.text).not.toContain("## README.md");
  });

  it("returns null when tree and readme both fail (no content)", async () => {
    makeGhApiMock({ ".default_branch": "main" });

    const r = await make().intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).toBeNull();
  });

  it("returns null when file content API fails", async () => {
    makeGhApiMock({ ".default_branch": "main" });

    const r = await make().intercept("https://github.com/owner/repo/blob/main/file.ts", {
      format: "text",
    });
    expect(r).toBeNull();
  });

  it("truncates file content at 100K chars via API", async () => {
    const fileContentB64 = Buffer.from("x".repeat(110_000)).toString("base64");
    makeGhApiMock({ ".default_branch": "main", ".content": fileContentB64 });

    const r = await make().intercept("https://github.com/owner/repo/blob/main/big.ts", {
      format: "text",
    });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("[File truncated at 100K chars]");
  });

  it("uses sizeNote when repo is oversized (API-only fallback)", async () => {
    const readmeB64 = Buffer.from("# Big Repo").toString("base64");
    makeGhApiMock({
      ".size": "400000",
      ".default_branch": "main",
      ".tree[].path": "file.ts",
      "repos/owner/repo/readme": readmeB64,
    });

    const r = await make().intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("Repository is");
    expect(r!.text).toContain("threshold");
  });

  it("uses provided ref instead of fetching default branch (blob with explicit ref)", async () => {
    const fileContentB64 = Buffer.from("const v = 2;").toString("base64");
    makeGhApiMock({ ".content": fileContentB64 });

    const r = await make().intercept("https://github.com/owner/repo/blob/feature-branch/file.ts", {
      format: "text",
    });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("const v = 2;");
  });

  it("clones repo via gh when gh available and size below threshold", async () => {
    const cloneTarget = mkdtempSync(join(tmpdir(), "pi-webbox-gh-clone-"));
    try {
      writeFileSync(join(cloneTarget, "README.md"), "# Cloned!");
      mockExecFile.mockImplementation((...args: unknown[]) => {
        const cmdArgs = args[1] as string[];
        const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
        if (cmdArgs[0] === "--version") {
          cb(null, "gh 2.0.0");
          return;
        }
        if (cmdArgs[0] === "api") {
          const jq = cmdArgs[3] as string | undefined;
          if (jq === ".size") {
            cb(null, "100");
            return;
          }
          if (jq === ".default_branch") {
            cb(null, "main");
            return;
          }
          cb(new Error("unexpected api"), "");
          return;
        }
        if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
          const targetPath = cmdArgs[3] as string;
          try {
            mkdirSync(targetPath, { recursive: true });
            writeFileSync(join(targetPath, "README.md"), "# Cloned!");
          } catch {
            /* ignore */
          }
          cb(null, "");
          return;
        }
        cb(new Error("unexpected"), "");
      });

      const r = await make().intercept("https://github.com/owner/repo", { format: "text" });
      expect(r).not.toBeNull();
      expect(r!.text).toContain("Repository cloned to:");
      expect(r!.text).toContain("README.md");
    } finally {
      rmSync(cloneTarget, { recursive: true, force: true });
    }
  });

  it("git fallback clone when gh unavailable (showGhHint + git clone path)", async () => {
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(new Error("not found"));
        return;
      }
      if (cmdArgs[0] === "clone") {
        const targetPath = cmdArgs[cmdArgs.length - 1] as string;
        try {
          mkdirSync(targetPath, { recursive: true });
          writeFileSync(join(targetPath, "index.ts"), "export default 1;");
        } catch {
          /* ignore */
        }
        cb(null, "");
        return;
      }
      cb(new Error("unexpected"), "");
    });

    const r = await make().intercept("https://github.com/owner/repo", { format: "text" });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("Repository cloned to:");
  });

  it("checkRepoSize: returns null when gh unavailable", async () => {
    makeGhUnavailable();
    const size = await make().checkRepoSize("owner", "repo");
    expect(size).toBeNull();
  });

  it("checkRepoSize: returns null on gh api error", async () => {
    makeGhAvailableApisFail();
    const size = await make().checkRepoSize("owner", "repo");
    expect(size).toBeNull();
  });

  it("checkRepoSize: returns numeric KB value", async () => {
    makeGhApiMock({ ".size": "12345" });
    const size = await make().checkRepoSize("owner", "repo");
    expect(size).toBe(12345);
  });

  it("checkRepoSize: returns null for non-numeric output", async () => {
    makeGhApiMock({ ".size": "not-a-number" });
    const size = await make().checkRepoSize("owner", "repo");
    expect(size).toBeNull();
  });

  it("checkGhAvailable: returns false when execFile fails", async () => {
    makeGhUnavailable();
    const result = await make().checkGhAvailable();
    expect(result).toBe(false);
  });

  it("checkGhAvailable: returns true when execFile succeeds", async () => {
    makeGhAvailableApisFail();
    const result = await make().checkGhAvailable();
    expect(result).toBe(true);
  });

  it("checkGhAvailable: caches the result (second call returns same value)", async () => {
    makeGhAvailableApisFail();
    const i = make();
    await i.checkGhAvailable();
    makeGhUnavailable();
    const second = await i.checkGhAvailable();
    expect(second).toBe(true);
  });

  it("signal abort between size check and clone start returns null", async () => {
    const controller = new AbortController();
    let sizeCheckDone = false;
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(null, "gh 2.0.0");
        return;
      }
      if (cmdArgs[0] === "api") {
        const jq = cmdArgs[3] as string | undefined;
        if (jq === ".size") {
          controller.abort();
          sizeCheckDone = true;
          cb(null, "100");
          return;
        }
      }
      cb(new Error("unexpected"), "");
    });
    const r = await make().intercept("https://github.com/owner/repo", {
      format: "text",
      signal: controller.signal,
    });
    expect(r).toBeNull();
    expect(sizeCheckDone).toBe(true);
  });

  it("signal abort after size check returns null", async () => {
    const controller = new AbortController();
    let sizeCallCount = 0;
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(null, "gh 2.0.0");
        return;
      }
      if (cmdArgs[0] === "api") {
        const jq = cmdArgs[3] as string | undefined;
        if (jq === ".size") {
          sizeCallCount++;
          controller.abort();
          cb(null, "100");
          return;
        }
      }
      cb(new Error("unexpected"), "");
    });
    const r = await make().intercept("https://github.com/owner/repo", {
      format: "text",
      signal: controller.signal,
    });
    expect(r).toBeNull();
    expect(sizeCallCount).toBe(1);
  });

  it("readReadme falls back through candidate list (README without .md)", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "pi-webbox-readme-"));
    try {
      writeFileSync(join(tmpDir, "README"), "Bare README content");
      const i = make();
      i.seedCloneCache("owner", "repo", {
        localPath: tmpDir,
        clonePromise: Promise.resolve(tmpDir),
      });
      const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
      expect(r!.text).toContain("Bare README content");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("buildDirListing: handles outside-repo symlink gracefully", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "pi-webbox-dir-"));
    try {
      writeFileSync(join(tmpDir, "normal.ts"), "");
      try {
        symlinkSync("/tmp", join(tmpDir, "escape-link"));
      } catch {
        /* skip if fails */
      }
      const i = make();
      i.seedCloneCache(
        "owner",
        "repo",
        { localPath: tmpDir, clonePromise: Promise.resolve(tmpDir) },
        "main",
      );
      const r = await i.intercept("https://github.com/owner/repo/tree/main", { format: "text" });
      expect(r).not.toBeNull();
      expect(r!.text).toContain("normal.ts");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("abort after a successful clone returns null", async () => {
    const controller = new AbortController();
    let cloneCallCount = 0;
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(null, "gh 2.0.0");
        return;
      }
      if (cmdArgs[0] === "api" && cmdArgs[3] === ".size") {
        cb(new Error("size unavailable"), "");
        return;
      }
      if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
        cloneCallCount++;
        const targetPath = cmdArgs[3] as string;
        try {
          mkdirSync(targetPath, { recursive: true });
        } catch {
          /* ignore */
        }
        controller.abort();
        cb(null, "");
        return;
      }
      cb(new Error("unexpected"), "");
    });
    const r = await make().intercept("https://github.com/owner/repo", {
      format: "text",
      signal: controller.signal,
    });
    expect(r).toBeNull();
    expect(cloneCallCount).toBe(1);
  });

  it("awaitCachedClone: signal aborted before clone promise resolves returns null", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "pi-webbox-abort-"));
    try {
      writeFileSync(join(tmpDir, "index.ts"), "");
      const controller = new AbortController();
      controller.abort();
      const i = make();
      i.seedCloneCache("owner", "repo", {
        localPath: tmpDir,
        clonePromise: Promise.resolve(tmpDir),
      });
      const r = await i.intercept("https://github.com/owner/repo", {
        format: "text",
        signal: controller.signal,
      });
      expect(r).toBeNull();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("concurrent clone: second intercept call reuses existing cache entry", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "pi-webbox-concurrent-"));
    try {
      writeFileSync(join(tmpDir, "index.ts"), "const x = 1;");
      const i = make();
      i.seedCloneCache("owner", "repo", {
        localPath: tmpDir,
        clonePromise: Promise.resolve(tmpDir),
      });
      const r = await i.intercept("https://github.com/owner/repo", { format: "text" });
      expect(r).not.toBeNull();
      expect(r!.text).toContain("index.ts");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("SHA URL with sizeNote: proceeds to fetchViaApi with commit SHA note", async () => {
    const sha = "b".repeat(40);
    const fileContentB64 = Buffer.from("const sha = true;").toString("base64");
    makeGhApiMock({ ".default_branch": "main", ".content": fileContentB64 });
    const r = await make().intercept(`https://github.com/owner/repo/blob/${sha}/file.ts`, {
      format: "text",
    });
    expect(r).not.toBeNull();
    expect(r!.text).toContain("Note: Commit SHA URLs use the GitHub API");
    expect(r!.text).toContain("const sha = true;");
  });

  it("maxRepoSizeMB override threshold is honored", async () => {
    // Override threshold to 50MB; with size=400MB, hits oversized path.
    const readmeB64 = Buffer.from("# Big Repo").toString("base64");
    makeGhApiMock({
      ".size": "400000",
      ".default_branch": "main",
      ".tree[].path": "file.ts",
      "repos/owner/repo/readme": readmeB64,
    });
    const r = await make({ maxRepoSizeMB: 50 }).intercept("https://github.com/owner/repo", {
      format: "text",
    });
    expect(r).not.toBeNull();
    expect(r!.text).toMatch(/threshold: 50/);
  });
});

// ---------------------------------------------------------------------------
// Path containment — a URL may not describe a directory outside clonePath
// ---------------------------------------------------------------------------

describe("parseGitHubUrl — traversal-shaped paths", () => {
  it.each([
    "https://github.com/..%2f..%2f..%2fsomewhere/r/blob/main/x.ts",
    "https://github.com/o/r%2f..%2f..%2f..%2felwhere/blob/main/x.ts",
    "https://github.com/o/r/tree/..%2f..%2f..%2f..%2foutside/file.ts",
    "https://github.com/o/r/tree/main%2f..%2f..%2f..%2foutside/file.ts",
    "https://github.com/o/r/tree/-x/file.ts",
    "https://github.com/o/r/tree/.%2fmain/file.ts",
  ])("refuses %s", (url) => {
    expect(parseGitHubUrl(url)).toBeNull();
  });

  it("keeps a slash-carrying ref — they are legitimate branch names", () => {
    const info = parseGitHubUrl("https://github.com/o/r/tree/feat%2fx/file.ts");
    expect(info).toMatchObject({ owner: "o", repo: "r", ref: "feat/x" });
  });

  it("keeps dotted repo names such as .github", () => {
    expect(parseGitHubUrl("https://github.com/o/.github")?.repo).toBe(".github");
  });
});

describe("clone target containment", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pi-webbox-clone-root-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("returns null for a traversal URL and writes nothing", async () => {
    makeGhUnavailable();
    const i = make({ clonePath: root });
    const r = await i.intercept("https://github.com/..%2f..%2f..%2fsomewhere/r", {
      format: "text",
    });
    expect(r).toBeNull();
    expect(readdirSync(root)).toEqual([]);
  });

  it("leaves a pre-existing directory that happens to carry the cache name", async () => {
    makeGhAvailableApisFail();
    const i = make({ clonePath: root });
    const stranger = join(root, "o__r");
    mkdirSync(stranger);
    writeFileSync(join(stranger, "keep.txt"), "keep");

    await i.intercept("https://github.com/o/r", { format: "text" });

    expect(existsSync(join(stranger, "keep.txt"))).toBe(true);
  });

  it("never deletes a seeded entry, which this instance did not create", () => {
    const target = mkdtempSync(join(tmpdir(), "pi-webbox-symlink-target-"));
    try {
      writeFileSync(join(target, "keep.txt"), "keep");
      const link = join(root, "entry");
      symlinkSync(target, link);
      const i = make({ clonePath: root });
      i.seedCloneCache("owner", "repo", {
        localPath: link,
        clonePromise: Promise.resolve(link),
      });

      i.reset();

      expect(existsSync(join(target, "keep.txt"))).toBe(true);
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it("clones once and serves the cached clone to the next call", async () => {
    let cloneCalls = 0;
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(null, "gh version 2.0.0");
        return;
      }
      if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
        cloneCalls++;
        cb(null, "");
        return;
      }
      cb(new Error("not found"), "");
    });

    const i = make({ clonePath: root });
    const first = await i.intercept("https://github.com/o/r", { format: "text" });
    const second = await i.intercept("https://github.com/o/r", { format: "text" });

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(cloneCalls).toBe(1);
  });

  it("removes its own directory when the clone fails", async () => {
    makeGhAvailableApisFail();
    const i = make({ clonePath: root });
    const r = await i.intercept("https://github.com/o/r", { format: "text" });
    expect(r).toBeNull();
    expect(readdirSync(root)).toEqual([]);
  });

  it("waits for the child to close before deleting a retired clone", async () => {
    let child: InstanceType<typeof EventEmitter> | null = null;
    let cloneCallback: (() => void) | null = null;
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(null, "gh version 2.0.0");
        return;
      }
      if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
        child = new EventEmitter();
        cloneCallback = () => cb(null, "");
        return child;
      }
      cb(new Error("not found"), "");
    });

    const i = make({ clonePath: root });
    const pending = i.intercept("https://github.com/o/r", { format: "text" });
    await vi.waitFor(() => {
      expect(cloneCallback).not.toBeNull();
    });
    // The callback arrives first; the process is still open.
    cloneCallback!();
    i.reset();
    await new Promise((resolve) => setImmediate(resolve));
    expect(readdirSync(root).filter((name) => name.startsWith("clone-"))).toHaveLength(1);

    child!.emit("close");
    await expect(pending).resolves.toBeNull();
    expect(readdirSync(root).filter((name) => name.startsWith("clone-"))).toEqual([]);
  });

  it("keeps the directory until close, even after the clone reports an error", async () => {
    let child: InstanceType<typeof EventEmitter> | null = null;
    let cloneCallback: (() => void) | null = null;
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(null, "gh version 2.0.0");
        return;
      }
      if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
        child = new EventEmitter();
        cloneCallback = () => cb(new Error("clone failed"), "");
        return child;
      }
      cb(new Error("not found"), "");
    });

    const i = make({ clonePath: root });
    const pending = i.intercept("https://github.com/o/r", { format: "text" });
    await vi.waitFor(() => {
      expect(cloneCallback).not.toBeNull();
    });
    cloneCallback!(); // the error is known, but the process is still open
    // The child also reports an `error` event while it is still running: that
    // alone must not authorize cleanup.
    child!.emit("error", new Error("clone failed"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(readdirSync(root).filter((name) => name.startsWith("clone-"))).toHaveLength(1);

    child!.emit("close");
    await expect(pending).resolves.toBeNull();
    expect(readdirSync(root).filter((name) => name.startsWith("clone-"))).toEqual([]);
  });

  it("retires an in-flight clone without serving it, then caches the next one", async () => {
    let releaseClone: (() => void) | null = null;
    let cloneCalls = 0;
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") {
        cb(null, "gh version 2.0.0");
        return;
      }
      if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
        cloneCalls++;
        if (releaseClone === null) {
          releaseClone = () => cb(null, "");
          return;
        }
        cb(null, "");
        return;
      }
      cb(new Error("not found"), "");
    });

    const i = make({ clonePath: root });
    // Two callers share the one in-flight clone.
    const firstWaiter = i.intercept("https://github.com/o/r", { format: "text" });
    const secondWaiter = i.intercept("https://github.com/o/r", { format: "text" });
    await vi.waitFor(() => {
      expect(releaseClone).not.toBeNull();
    });
    const [oldDir] = readdirSync(root).filter((name) => name.startsWith("clone-"));

    i.reset();
    // The subprocess is still running: its directory must not be pulled out
    // from under it. The new clone has already claimed a fresh directory.
    expect(readdirSync(root).filter((name) => name.startsWith("clone-"))).toHaveLength(1);
    const afterReset = i.intercept("https://github.com/o/r", { format: "text" });
    await vi.waitFor(() => {
      expect(cloneCalls).toBe(2);
    });
    const dirs = readdirSync(root).filter((name) => name.startsWith("clone-"));
    expect(dirs).toHaveLength(2);
    expect(dirs).toContain(oldDir);

    releaseClone!();
    await expect(firstWaiter).resolves.toBeNull();
    await expect(secondWaiter).resolves.toBeNull();
    await expect(afterReset).resolves.not.toBeNull();

    // Only the retired directory is gone; the new generation's cache is intact.
    const remaining = readdirSync(root).filter((name) => name.startsWith("clone-"));
    expect(remaining).toHaveLength(1);
    expect(remaining).not.toContain(oldDir);

    // ...and the next request is served from that cache without cloning again.
    await i.intercept("https://github.com/o/r", { format: "text" });
    expect(cloneCalls).toBe(2);
  });

  it("never deletes through a symlink planted in place of its directory", async () => {
    const outside = mkdtempSync(join(tmpdir(), "pi-webbox-replaced-"));
    let plantedPath: string | null = null;
    try {
      writeFileSync(join(outside, "keep.txt"), "keep");
      mockExecFile.mockImplementation((...args: unknown[]) => {
        const cmdArgs = args[1] as string[];
        const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
        if (cmdArgs[0] === "--version") {
          cb(null, "gh version 2.0.0");
          return;
        }
        if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
          // Record the directory we allocated, then swap it for a symlink.
          plantedPath = cmdArgs[3] as string;
          rmSync(plantedPath, { recursive: true, force: true });
          symlinkSync(outside, plantedPath);
          cb(new Error("failed"), "");
          return;
        }
        cb(new Error("not found"), "");
      });

      const i = make({ clonePath: root });
      await i.intercept("https://github.com/o/r", { format: "text" });

      expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    } finally {
      if (plantedPath) rmSync(plantedPath, { force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reset() refuses to delete a directory outside clonePath", () => {
    const outside = mkdtempSync(join(tmpdir(), "pi-webbox-outside-"));
    try {
      writeFileSync(join(outside, "keep.txt"), "keep");
      const i = make({ clonePath: root });
      i.seedCloneCache("owner", "repo", {
        localPath: join(outside, "victim"),
        clonePromise: Promise.resolve(null),
      });
      i.seedCloneCache("owner", "other", {
        localPath: outside,
        clonePromise: Promise.resolve(null),
      });

      i.reset();

      expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// readReadme containment
// ---------------------------------------------------------------------------

describe("readReadme containment", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "pi-webbox-readme-link-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("does not read a README that links outside the clone", async () => {
    const outside = mkdtempSync(join(tmpdir(), "pi-webbox-readme-outside-"));
    try {
      writeFileSync(join(outside, "secret.md"), "OUTSIDE-SECRET");
      symlinkSync(join(outside, "secret.md"), join(tempDir, "README.md"));

      const i = make();
      i.seedCloneCache("owner", "repo", {
        localPath: tempDir,
        clonePromise: Promise.resolve(tempDir),
      });
      const r = await i.intercept("https://github.com/owner/repo", { format: "text" });

      expect(r).not.toBeNull();
      expect(r!.text).not.toContain("OUTSIDE-SECRET");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("clone lifecycle — argv, ownership, cleanup", () => {
  it("passes gh clone the depth/single-branch flags behind an option terminator", async () => {
    mockSuccessfulClone();
    await make().intercept("https://github.com/owner/repo", { format: "text" });

    const cloneCall = mockExecFile.mock.calls.find((args) => (args[1] as string[])[0] === "repo");
    expect(cloneCall?.[0]).toBe("gh");
    expect(cloneCall?.[1]).toEqual([
      "repo",
      "clone",
      "owner/repo",
      cloneDir(),
      "--",
      "--depth",
      "1",
      "--single-branch",
    ]);
  });

  it("passes a ref through to gh clone as its own flag", async () => {
    mockSuccessfulClone();
    await make().intercept("https://github.com/owner/repo/tree/release/2", { format: "text" });

    const cloneCall = mockExecFile.mock.calls.find((args) => (args[1] as string[])[0] === "repo");
    expect(cloneCall?.[1]).toEqual([
      "repo",
      "clone",
      "owner/repo",
      cloneDir(),
      "--",
      "--depth",
      "1",
      "--single-branch",
      "--branch",
      "release",
    ]);
  });

  it("passes git clone the https URL and the same depth flags", async () => {
    mockExecFile.mockImplementation((...args: unknown[]) => {
      const cmdArgs = args[1] as string[];
      const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
      if (cmdArgs[0] === "--version") return cb(new Error("gh: not found"));
      if (cmdArgs[0] === "clone") {
        const target = cmdArgs[cmdArgs.length - 1] as string;
        mkdirSync(target, { recursive: true });
        return cb(null, "");
      }
      return cb(new Error("not found"));
    });

    await make().intercept("https://github.com/owner/repo", { format: "text" });

    const gitCall = mockExecFile.mock.calls.find((args) => args[0] === "git");
    expect(gitCall?.[0]).toBe("git");
    expect(gitCall?.[1]).toEqual([
      "clone",
      "--depth",
      "1",
      "--single-branch",
      "https://github.com/owner/repo.git",
      cloneDir(),
    ]);
  });

  it("removes the directory it created on reset", async () => {
    mockSuccessfulClone();
    const interceptor = make();
    await interceptor.intercept("https://github.com/owner/repo", { format: "text" });
    const dir = cloneDir();
    expect(existsSync(dir)).toBe(true);

    interceptor.reset();

    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(defaultCloneRoot)).toEqual([]);
  });

  it("keeps a directory that was replaced by a different one at the same path", async () => {
    mockSuccessfulClone();
    const interceptor = make();
    await interceptor.intercept("https://github.com/owner/repo", { format: "text" });
    const dir = cloneDir();
    const keptAside = `${dir}.kept`;

    // Renaming keeps the original directory (and its inode) alive, so the
    // replacement at the same path is a genuinely different object.
    renameSync(dir, keptAside);
    mkdirSync(dir);
    writeFileSync(join(dir, "someone-elses.txt"), "keep");
    expect(statSync(keptAside).ino).not.toBe(statSync(dir).ino);

    interceptor.reset();

    expect(existsSync(join(dir, "someone-elses.txt"))).toBe(true);
  });

  it("keeps a directory whose path is now a symlink to elsewhere", async () => {
    mockSuccessfulClone();
    const interceptor = make();
    await interceptor.intercept("https://github.com/owner/repo", { format: "text" });
    const dir = cloneDir();
    const elsewhere = mkdtempSync(join(tmpdir(), "pi-webbox-elsewhere-"));
    try {
      writeFileSync(join(elsewhere, "keep.txt"), "keep");
      rmSync(dir, { recursive: true, force: true });
      symlinkSync(elsewhere, dir);

      interceptor.reset();

      // Both halves matter: the link itself survives, and so does what it
      // points at (deleting through it would take the target's contents).
      expect(lstatSync(dir).isSymbolicLink()).toBe(true);
      expect(existsSync(join(elsewhere, "keep.txt"))).toBe(true);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

/**
 * Answers `gh` successfully and materialises a clone directory, the way a
 * successful `gh repo clone` would.
 */
function mockSuccessfulClone(): void {
  mockExecFile.mockImplementation((...args: unknown[]) => {
    const cmdArgs = args[1] as string[];
    const cb = args[args.length - 1] as (err: Error | null, stdout?: string) => void;
    if (cmdArgs[0] === "--version") return cb(null, "gh version 2.0.0");
    if (cmdArgs[0] === "api" && cmdArgs[3] === ".size") return cb(null, "100");
    if (cmdArgs[0] === "repo" && cmdArgs[1] === "clone") {
      const target = cmdArgs[3] as string;
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "README.md"), "# Cloned!");
      return cb(null, "");
    }
    return cb(new Error("not found"), "");
  });
}

function cloneDir(): string {
  const [dir] = readdirSync(defaultCloneRoot);
  expect(dir).toBeDefined();
  return join(defaultCloneRoot, dir as string);
}
