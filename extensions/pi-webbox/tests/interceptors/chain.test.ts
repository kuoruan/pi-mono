/**
 * The interceptor chain's one decision: which interceptors are active.
 *
 * `/webbox`-side opt-in is a two-tier resolution (user config beats the
 * programmatic default), and the only honest way to test it is to ask the
 * builder what it produced — asserting "the provider answered" cannot tell an
 * enabled chain that fell through from a chain that was never built. The two
 * tool-level tests at the bottom cover the one thing the builder cannot: that
 * the registered `web_fetch` actually uses whatever the builder returned.
 */

import { rmSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { getConfigPath } from "#src/config/config.ts";
import { createInterceptorChain } from "#src/fetch/interceptors/index.ts";
import { createMockCtx, registerAndCapture, resultText, writeConfig } from "#test/support/index.ts";
import { resetTransport, respondWith } from "#test/support/transport.ts";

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
function runWebFetch(url: string) {
  const { captured } = registerAndCapture();
  return captured.tools
    .get("web_fetch")
    ?.execute?.("tc", { url }, undefined as never, undefined as never, createMockCtx());
}

const CONFIG_PATH = getConfigPath();

beforeEach(() => {
  resetTransport();
  ghAvailable = false;
  rmSync(CONFIG_PATH, { force: true });
});

describe("interceptor opt-in resolution", () => {
  const cases: Array<{
    name: string;
    user?: boolean | { maxRepoSizeMB?: number };
    consumer?: boolean;
    enabled: boolean;
  }> = [
    { name: "nothing configured stays off", enabled: false },
    { name: "consumer opt-in alone enables it", consumer: true, enabled: true },
    { name: "user config true enables it", user: true, enabled: true },
    {
      name: "an object form implies opt-in",
      user: { maxRepoSizeMB: 999 },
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

    const chain = createInterceptorChain({ github: consumer });

    expect(chain.github !== null).toBe(enabled);
    expect(chain.interceptors.map((interceptor) => interceptor.name)).toEqual(
      enabled ? ["github"] : [],
    );
  });

  it("carries the user's object options into the built interceptor", () => {
    writeConfig({ interceptors: { github: { maxRepoSizeMB: 42, cloneTimeoutSeconds: 7 } } });

    const chain = createInterceptorChain();
    const options = chain.github?.resolvedOptions;

    expect(options).toMatchObject({ enabled: true, maxRepoSizeMB: 42, cloneTimeoutSeconds: 7 });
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
