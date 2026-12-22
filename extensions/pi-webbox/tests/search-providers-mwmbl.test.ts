/**
 * Mwmbl's keyless JSON search API: the request shape, optional key header,
 * mapping to search results, and the provider's declared limits.
 */

import { describe, expect, it } from "vitest";

import { MWMBL_DEFAULT_URL, MWMBL_PROVIDER_META } from "#src/providers/mwmbl.ts";
import type { SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import { type Sent, useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";

const { stub: stubOn } = useProviderServer();
const MWMBL_URL = "https://api.mwmbl.org/api/v2/search/";

function stubJson(body: unknown, status = 200): Sent[] {
  return stubOn(
    (url) => url.startsWith(MWMBL_URL),
    () => new Response(JSON.stringify(body), { status }),
  );
}

async function search(query: string, args: Record<string, unknown> = {}) {
  writeConfig({ provider: "mwmbl" });
  const { captured } = await registerAndCapture();
  const r = await captured.tools
    .get("web_search")
    ?.execute?.("tc", { query, ...args }, undefined, undefined, createMockCtx());
  return r!;
}

describe("MWMBL_PROVIDER_META", () => {
  it("declares an optional key and search-only capability", () => {
    expect(MWMBL_PROVIDER_META.connection).toEqual({
      apiKey: { required: false, env: ["MWMBL_API_KEY"] },
      baseUrl: { required: true, env: ["MWMBL_URL"], default: MWMBL_DEFAULT_URL },
    });
    expect(MWMBL_PROVIDER_META.headers).toEqual({ api: true });
    expect("features" in MWMBL_PROVIDER_META.search).toBe(false);
    expect("fetch" in MWMBL_PROVIDER_META).toBe(false);
  });
});

describe("web_search.execute — mwmbl", () => {
  it("queries the keyless JSON endpoint and maps content to snippets", async () => {
    const sent = stubJson({
      query: "hello world",
      number_of_results: 2,
      results: [
        {
          title: "Example",
          url: "https://example.com/",
          content: "An example result",
          engine: "mwmbl",
          score: 1,
        },
        {
          title: "Second",
          url: "https://second.example/",
          content: "Another result",
        },
      ],
    });

    const r = await search("hello world");

    const url = new URL(sent[0].url);
    expect(`${url.origin}${url.pathname}`).toBe(MWMBL_URL);
    expect(url.searchParams.get("q")).toBe("hello world");
    expect(sent[0].headers.get("accept")).toBe("application/json");
    expect(sent[0].headers.get("x-api-key")).toBeNull();
    expect((r.details as SearchDetails).backend).toBe("mwmbl");
    expect((r.details as SearchDetails).results).toEqual([
      { title: "Example", url: "https://example.com/", snippet: "An example result" },
      { title: "Second", url: "https://second.example/", snippet: "Another result" },
    ]);
  });

  it("sends MWMBL_API_KEY in the X-API-Key header when configured", async () => {
    process.env.MWMBL_API_KEY = "env-key";
    writeConfig({ provider: "mwmbl", apiKeys: { mwmbl: "config-key" } });
    const sent = stubJson({ results: [] });
    const { captured } = await registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());

    expect(sent[0].headers.get("x-api-key")).toBe("env-key");
    expect(sent[0].url).not.toContain("env-key");
  });

  it("falls back to apiKeys.mwmbl when the environment key is unset", async () => {
    writeConfig({ provider: "mwmbl", apiKeys: { mwmbl: "config-key" } });
    const sent = stubJson({ results: [] });
    const { captured } = await registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());

    expect(sent[0].headers.get("x-api-key")).toBe("config-key");
  });

  it("uses MWMBL_URL over baseUrls.mwmbl and the default", async () => {
    process.env.MWMBL_URL = "http://env-mwmbl:9000";
    writeConfig({ provider: "mwmbl", baseUrls: { mwmbl: "http://config-mwmbl:9000" } });
    const sent = stubOn(
      (url) => url.startsWith("http://env-mwmbl:9000/"),
      () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());

    expect(new URL(sent[0].url).host).toBe("env-mwmbl:9000");
    expect(new URL(sent[0].url).pathname).toBe("/api/v2/search/");
  });

  it("falls back to baseUrls.mwmbl when MWMBL_URL is unset", async () => {
    writeConfig({ provider: "mwmbl", baseUrls: { mwmbl: "http://config-mwmbl:9000/" } });
    const sent = stubOn(
      (url) => url.startsWith("http://config-mwmbl:9000/"),
      () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());

    expect(sent[0].url).not.toContain("9000//api");
    expect(new URL(sent[0].url).pathname).toBe("/api/v2/search/");
  });

  it("keeps at most max_results rows", async () => {
    stubJson({
      results: Array.from({ length: 8 }, (_, i) => ({
        title: `T${i}`,
        url: `https://r/${i}`,
        content: `snip ${i}`,
      })),
    });

    const r = await search("x", { max_results: 3 });

    expect((r.details as SearchDetails).results).toHaveLength(3);
  });

  it("normalizes missing fields on result rows to empty strings", async () => {
    stubJson({ results: [{}] });

    const r = await search("x");

    expect((r.details as SearchDetails).results).toEqual([{ title: "", url: "", snippet: "" }]);
  });

  it("returns the no-results envelope for an empty results array", async () => {
    stubJson({ results: [] });

    const r = await search("x");

    expect(r.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
  });

  it.each([
    ["recency", { recency: "day" }],
    ["include_domains", { include_domains: ["example.com"] }],
    ["exclude_domains", { exclude_domains: ["spam.example.com"] }],
    ["language", { language: "en" }],
    ["region", { region: "us" }],
  ])("rejects unsupported %s filters before requesting", async (filter, args) => {
    writeConfig({ provider: "mwmbl" });
    const sent = stubJson({ results: [] });
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x", ...args }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(new RegExp(`does not support ${filter} filtering`));
    expect(sent).toHaveLength(0);
  });

  it("forwards configured headers.mwmbl.api headers", async () => {
    writeConfig({
      provider: "mwmbl",
      headers: { mwmbl: { api: { "X-Test": "yes" } } },
    });
    const sent = stubJson({ results: [] });
    const { captured } = await registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());

    expect(sent[0].headers.get("x-test")).toBe("yes");
  });

  it("wraps a plain server failure without a key or quota hint", async () => {
    writeConfig({ provider: "mwmbl" });
    stubOn(
      (url) => url.startsWith(MWMBL_URL),
      () => new Response("oops", { status: 500 }),
    );
    const { captured } = await registerAndCapture();
    const error = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx())
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ category: "retryable-http", status: 500 });
    expect((error as Error).message).toMatch(/Mwmbl Search API error \(500\): oops/);
    expect((error as Error).message).not.toContain("MWMBL_API_KEY");
    expect((error as Error).message).not.toContain("rate limit");
  });

  it("wraps non-2xx as 'Mwmbl Search API error (status)' with a quota hint on 429", async () => {
    writeConfig({ provider: "mwmbl" });
    stubOn(
      (url) => url.startsWith(MWMBL_URL),
      () => new Response("rate limited", { status: 429 }),
    );
    const { captured } = await registerAndCapture();
    const error = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx())
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ category: "retryable-http", status: 429 });
    expect((error as Error).message).toMatch(
      /Mwmbl Search API error \(429\).*rate limit or monthly quota/,
    );
  });

  it("points an invalid key at MWMBL_API_KEY", async () => {
    writeConfig({ provider: "mwmbl" });
    stubOn(
      (url) => url.startsWith(MWMBL_URL),
      () => new Response("unauthorized", { status: 401 }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/Mwmbl Search API error \(401\).*MWMBL_API_KEY/);
  });
});
