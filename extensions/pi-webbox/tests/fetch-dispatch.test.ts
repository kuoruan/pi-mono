/** `web_fetch` dispatch: interceptors, slot bindings and resolution order. */

import { describe, expect, it, vi } from "vitest";

import { registerWebTools } from "#src/extension.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { createMockCtx, createMockPi } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { createTestPageFetcher, respondWith, transportCalls } from "./support/transport.ts";

const { stub } = useProviderServer();

describe("web_fetch.execute — interceptor before provider credentials", () => {
  it("answers from a matched interceptor even when the fetch provider has no key", async () => {
    // The interceptor's first refusal must not depend on whether the provider
    // could have run: resolving it happens only after the chain declines.
    writeConfig({ provider: { fetch: "tavily" }, interceptors: { github: true } });
    // The vendor endpoint is stubbed so a second, credential-driven call would
    // be visible: there must be none.
    const sent = stub(
      () => true,
      () => new Response("unexpected provider request", { status: 500 }),
    );
    const { captured, chain } = await registerAndCapture();
    const interceptor = chain.interceptors.find((entry) => entry.name === "github");
    if (!interceptor) throw new Error("expected the github interceptor to be active");
    const intercept = vi
      .spyOn(interceptor, "intercept")
      .mockResolvedValue({ text: "# answered by an interceptor" });

    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/blob/main/file.ts" },
        undefined,
        undefined,
        createMockCtx(),
      );

    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("answered by an interceptor"),
    });
    expect(intercept).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    intercept.mockRestore();
  });

  it("reports the missing key only when the interceptor declines, with no request sent", async () => {
    writeConfig({ provider: { fetch: "tavily" }, interceptors: { github: true } });
    const sent = stub(
      () => true,
      () => new Response("unexpected provider request", { status: 500 }),
    );
    const { captured, chain } = await registerAndCapture();
    const interceptor = chain.interceptors.find((entry) => entry.name === "github");
    if (!interceptor) throw new Error("expected the github interceptor to be active");
    const intercept = vi.spyOn(interceptor, "intercept").mockResolvedValue(null);

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com/page.html" },
          undefined,
          undefined,
          createMockCtx(),
        ),
    ).rejects.toThrow('Provider "tavily" needs an API key');

    expect(intercept).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    intercept.mockRestore();
  });
});

describe("web_fetch.execute — github intercept", () => {
  it("default OFF: github.com URLs go straight to active provider (no interceptor registered)", async () => {
    // No opt-in and no config, so the chain is empty: the provider fetches a
    // github.com URL like any other.
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    respondWith(
      new Response("<html><body>plain github page</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { pi, captured } = createMockPi();
    await registerWebTools(pi, { pageFetcher: createTestPageFetcher() }); // no opt-in → off
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/blob/main/file.ts" },
        undefined,
        undefined,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("plain github page") });
  });

  it("user config wins: { interceptors: { github: false } } overrides consumer opt-in", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", interceptors: { github: false } });
    respondWith(
      new Response("<html><body>plain github page</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { pi, captured } = createMockPi();
    await registerWebTools(pi, {
      interceptors: { github: true },
      pageFetcher: createTestPageFetcher(),
    });
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/blob/main/file.ts" },
        undefined,
        undefined,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("plain github page") });
  });

  it("falls back to provider.fetch when parseGitHubUrl returns null (non-code github URL)", async () => {
    // Even with the interceptor enabled, github.com/owner/repo/issues lands
    // in NON_CODE_SEGMENTS, so intercept() returns null and the chain falls
    // through to the active provider's fetch.
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", interceptors: { github: true } });
    respondWith(
      new Response("<html><body>GitHub Issues page</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/issues" },
        undefined,
        undefined,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ type: "text" });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("GitHub Issues page") });
  });

  it("does not intercept non-GitHub URLs — active provider handles them", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", interceptors: { github: true } });
    respondWith(
      new Response("<html><body>Not GitHub</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ type: "text" });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Not GitHub") });
  });

  it("SSRF guard fires before github.com hostname check — refuses private/loopback addresses", async () => {
    // Confirms parseAndAssertHttpUrl() runs first; private IPs cannot sneak
    // through by having a github.com-shaped path segment.
    writeConfig({ interceptors: { github: true } });
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "http://192.168.1.1/owner/repo/blob/main/file.ts" },
          undefined,
          undefined,
          createMockCtx(),
        ),
    ).rejects.toThrow(/non-public/i);
  });
});

describe("web_fetch.execute — the fetch slot", () => {
  it("runs the configured fetch provider's native extraction", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: { fetch: "tavily" } });
    stub(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "extracted text" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted text") });
  });

  it("throws for a fetch provider it cannot build (no silent fallback)", async () => {
    // The slot names a provider that declares a key nobody supplied, so the
    // adapter cannot be built and the generic path must not silently take over.
    writeConfig({ provider: { fetch: "tavily" } });
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(
      'Provider "tavily" needs an API key (set TAVILY_API_KEY). Run /webbox config to configure it.',
    );
  });
});

// The order of the resolution steps inside web_fetch.execute is
// load-bearing and invisible from any single helper: URL guard first, then the
// interceptor chain gets a chance to answer, and only when it declines is the
// active provider resolved and constructed. Pinned here so a later refactor
// cannot reorder them silently.
describe("web_fetch.execute — resolution order", () => {
  it("rejects a bad URL before the provider is constructed", async () => {
    // No key is set for the configured provider, so seeing the URL error first
    // proves the URL guard runs before the provider is resolved.
    writeConfig({ provider: { fetch: "tavily" } });
    const sent = stub(
      () => true,
      () => new Response("unexpected request", { status: 500 }),
    );
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "ftp://example.com/file.txt" },
          undefined,
          undefined,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Unsupported URL protocol: ftp:/);
    expect(sent).toHaveLength(0);
  });

  it("reports a fetch provider it cannot build, before sending any request", async () => {
    // The chain resolves the provider only once an interceptor has declined
    // (see fetch-content.test.ts); a missing declared key fails there, and
    // nothing has been sent.
    writeConfig({ provider: { fetch: "tavily" } });
    const sent = stub(
      () => true,
      () => new Response("unexpected request", { status: 500 }),
    );
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com/page.html" },
          undefined,
          undefined,
          createMockCtx(),
        ),
    ).rejects.toThrow("needs an API key (set TAVILY_API_KEY)");
    expect(sent).toHaveLength(0);
  });
});
