/**
 * The interceptor chain's one decision: which interceptors are active.
 *
 * `/webbox`-side opt-in resolves in tiers (user config beats the
 * programmatic default), and the only honest way to test it is to ask the
 * builder what it produced — asserting "the provider answered" cannot tell an
 * enabled chain that fell through from a chain that was never built. The
 * tool-level tests at the bottom cover the one thing the builder cannot: that
 * the registered `web_fetch` actually uses whatever the builder returned.
 */

import { rmSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { getConfigPath, readConfig } from "#src/config/config.ts";
import { createInterceptorChain } from "#src/fetch/interceptors/index.ts";
import { writeConfig } from "#tests/support/config.ts";
import { createMockCtx } from "#tests/support/pi.ts";
import { registerAndCapture } from "#tests/support/register.ts";
import { resultText } from "#tests/support/tool-result.ts";
import { respondWith } from "#tests/support/transport.ts";

import { createExecFileFake, type FakeExecFile } from "./github-fake.ts";

// No real `gh`/`git`: the interceptor's own suite owns subprocess behaviour, and
// a chain test must not depend on what happens to be installed. `ghAvailable`
// switches the stub between "installed and answering" and "not installed", so
// one test can prove the interceptor actually served a request.
let ghAvailable = false;

// One fake `execFile` per the shared child-process protocol: the callback the
// script answers with, then the default child's `close` one microtask later —
// `execClone` waits for both (see ./github-fake.ts).
const gh = createExecFileFake((_file, cmdArgs, callback) => {
  if (!ghAvailable) {
    callback(new Error("gh: not found"));
    return;
  }
  const query = cmdArgs.join(" ");
  if (query.includes("--version")) callback(null, "gh version 2.0.0");
  else if (query.includes(".default_branch")) callback(null, "main");
  else if (query.includes(".tree[].path")) callback(null, "src/index.ts\nREADME.md");
  else if (query.includes("readme")) callback(null, Buffer.from("# Repo").toString("base64"));
  else callback(new Error("not found"));
});

// The factory cannot touch `gh` yet (it runs while this file's imports are
// being hoisted), so it defers to it per call.
vi.mock("node:child_process", () => ({
  execFile: (...args: Parameters<FakeExecFile["execFile"]>) => gh.execFile(...args),
}));

/**
 * Runs `web_fetch` through a freshly registered extension.
 *
 * @param url - The URL to fetch.
 * @returns The tool result.
 */
async function runWebFetch(url: string) {
  const { captured } = await registerAndCapture();
  return captured.tools
    .get("web_fetch")
    ?.execute?.("tc", { url }, undefined, undefined, createMockCtx());
}

const CONFIG_PATH = getConfigPath();

beforeEach(() => {
  ghAvailable = false;
  rmSync(CONFIG_PATH, { force: true });
});

describe("interceptor opt-in resolution", () => {
  const cases: Array<{
    name: string;
    user?: boolean | { maxRepoSize?: string };
    consumer?: boolean;
    enabled: boolean;
  }> = [
    { name: "nothing configured stays off", enabled: false },
    { name: "consumer opt-in alone enables it", consumer: true, enabled: true },
    { name: "user config true enables it", user: true, enabled: true },
    {
      name: "an object form implies opt-in",
      user: { maxRepoSize: "999MB" },
      enabled: true,
    },
    {
      name: "user config false beats consumer opt-in",
      user: false,
      consumer: true,
      enabled: false,
    },
    { name: "user config true beats an absent consumer default", user: true, enabled: true },
  ];

  it.each(cases)("$name", ({ user, consumer, enabled }) => {
    writeConfig({ interceptors: user === undefined ? undefined : { github: user } });

    const chain = createInterceptorChain({
      config: readConfig().interceptors,
      consumer: consumer === undefined ? undefined : { github: consumer },
    });

    const github = chain.describe().find((entry) => entry.name === "github");
    expect(github?.enabled).toBe(enabled);
    expect(chain.interceptors.map((interceptor) => interceptor.name)).toEqual(
      enabled ? ["github"] : [],
    );
  });

  it("carries the user's object options into the status report", () => {
    writeConfig({
      interceptors: {
        github: { maxRepoSize: "42MB", cloneTimeout: "7s" },
      },
    });

    const chain = createInterceptorChain({ config: readConfig().interceptors });
    const github = chain.describe().find((entry) => entry.name === "github");

    expect(github).toMatchObject({
      enabled: true,
      options: {
        enabled: true,
        maxRepoSizeBytes: 42 * 1024 * 1024,
        cloneTimeoutMs: 7000,
      },
    });
  });

  it("ignores removed maxRepoSizeMB and cloneTimeoutSeconds config keys", () => {
    writeConfig({
      interceptors: {
        github: { maxRepoSizeMB: 42, cloneTimeoutSeconds: 7 } as never,
      },
    });

    const chain = createInterceptorChain({ config: readConfig().interceptors });
    const github = chain.describe().find((entry) => entry.name === "github");

    expect(github).toMatchObject({
      enabled: true,
      options: {
        maxRepoSizeBytes: 350 * 1024 * 1024,
        cloneTimeoutMs: 30_000,
      },
    });
  });

  it("reports the disabled status with no entry or interceptor", () => {
    const chain = createInterceptorChain();

    expect(chain.describe()).toEqual([{ name: "github", enabled: false }]);
    expect(chain.entries).toEqual([]);
    expect(chain.interceptors).toEqual([]);
  });

  it("reads the options it is given rather than the config on disk", () => {
    writeConfig({ interceptors: { github: true } });

    const chain = createInterceptorChain({
      config: { github: false },
      consumer: { github: true },
    });

    expect(chain.describe()).toEqual([{ name: "github", enabled: false }]);
    expect(chain.interceptors).toEqual([]);
  });

  it("resets every entry the chain created", () => {
    const chain = createInterceptorChain({ config: { github: true } });
    const entry = chain.entries[0];
    if (!entry) throw new Error("expected the github entry");
    const original = entry.reset!;
    const reset = vi.fn<() => void>(original);
    entry.reset = reset;

    chain.reset();

    expect(reset).toHaveBeenCalledTimes(1);
  });
});

describe("web_fetch uses the chain the builder returned", () => {
  it("an enabled chain that declines the URL falls through to the fetch path", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", interceptors: { github: true } });
    respondWith(
      () =>
        new Response("<html><body>fallback body</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );

    // `/issues` is parsed as a non-code GitHub URL: the interceptor is active
    // but declines, which must not stop the request from being served.
    const result = await runWebFetch("https://github.com/owner/repo/issues");

    expect(result?.content[0]).toMatchObject({
      text: expect.stringContaining("fallback body"),
    });
  });

  it("an enabled chain answers a GitHub URL itself, without the fetch path", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    ghAvailable = true;
    writeConfig({ provider: "brave", interceptors: { github: true } });
    respondWith(
      () =>
        new Response("<html><body>vanilla</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );

    const result = await runWebFetch("https://github.com/owner/repo");

    // `## Structure` and the tree listing only exist on the interceptor route.
    const text = resultText(result);
    expect(result).not.toBeNull();
    expect(text).toContain("## Structure");
    expect(text).toContain("src/index.ts");
    expect(text).not.toContain("vanilla");
  });

  it("a disabled chain sends the same GitHub URL to the fetch path", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    ghAvailable = true;
    writeConfig({ provider: "brave", interceptors: { github: false } });
    respondWith(
      () =>
        new Response("<html><body>vanilla</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );

    const result = await runWebFetch("https://github.com/owner/repo");

    expect(result?.content[0]).toMatchObject({ text: expect.stringContaining("vanilla") });
  });
});
