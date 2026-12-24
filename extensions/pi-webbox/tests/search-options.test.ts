import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HttpResponse } from "msw";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { providerModulesDir } from "#src/catalog/module-loader.ts";
import { parseSearchRequest } from "#src/search/request.ts";
import type { BatchSearchDetails, SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { resultText } from "./support/tool-result.ts";

const { stub } = useProviderServer();
const MODULES_DIR = providerModulesDir();

function searchTool(captured: Awaited<ReturnType<typeof registerAndCapture>>["captured"]) {
  return captured.tools.get("web_search");
}

beforeEach(() => {
  rmSync(MODULES_DIR, { recursive: true, force: true });
});

afterAll(() => {
  rmSync(MODULES_DIR, { recursive: true, force: true });
});

describe("web_search max_results parsing", () => {
  it("defaults invalid input and clamps both bounds", () => {
    expect(parseSearchRequest({ query: "x" }).maxResults).toBe(5);
    expect(parseSearchRequest({ query: "x", max_results: Number.NaN }).maxResults).toBe(5);
    expect(parseSearchRequest({ query: "x", max_results: -3 }).maxResults).toBe(1);
    expect(parseSearchRequest({ query: "x", max_results: 0 }).maxResults).toBe(1);
    expect(parseSearchRequest({ query: "x", max_results: 1.9 }).maxResults).toBe(1);
    expect(parseSearchRequest({ query: "x", max_results: 2.9 }).maxResults).toBe(2);
    expect(parseSearchRequest({ query: "x", max_results: 99 }).maxResults).toBe(10);
  });
});

describe("web_search filters", () => {
  it("maps recency and domain filters to Tavily's native fields", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    const sent = stub(
      (url) => url.includes("api.tavily.com/search"),
      () => HttpResponse.json({ results: [] }),
    );
    const { captured } = await registerAndCapture();
    await searchTool(captured)?.execute?.(
      "tc",
      {
        query: "pi",
        recency: "week",
        include_domains: ["Example.com", "docs.example.com"],
        exclude_domains: ["spam.example.com"],
      },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({
      query: "pi",
      time_range: "week",
      include_domains: ["example.com", "docs.example.com"],
      exclude_domains: ["spam.example.com"],
    });
  });

  it("refuses an unsupported filter before any request", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    const sent = stub(
      (url) => url.includes("api.search.brave.com"),
      () => HttpResponse.json({ web: { results: [] } }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "pi", include_domains: ["example.com"] },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/does not support include_domains filtering/);
    expect(sent).toHaveLength(0);
  });

  it("maps Brave recency to freshness", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    const sent = stub(
      (url) => url.includes("api.search.brave.com"),
      () => HttpResponse.json({ web: { results: [] } }),
    );
    const { captured } = await registerAndCapture();
    await searchTool(captured)?.execute?.(
      "tc",
      { query: "pi", recency: "month" },
      undefined,
      undefined,
      createMockCtx(),
    );
    const url = new URL(sent[0]?.url ?? "");
    expect(url.searchParams.get("freshness")).toBe("pm");
  });

  it("rejects malformed domains before the provider runs", async () => {
    const { captured } = await registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "pi", include_domains: ["https://example.com/path"] },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/Invalid domain/);
  });

  it("passes language and region to custom providers that declare them", async () => {
    mkdirSync(MODULES_DIR, { recursive: true });
    writeFileSync(
      join(MODULES_DIR, "localized.js"),
      `export default {
        name: "localized",
        label: "Localized",
        search: {
          filters: { supportedKeys: ["language", "region"] },
          async run(query, context) {
            return { results: [{ title: query, url: "https://example.com/", snippet: context.filters.language + ":" + context.filters.region }] };
          },
        },
      };`,
    );
    writeConfig({ provider: "localized" });
    const { captured } = await registerAndCapture();
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { query: "pi", language: "EN", region: "us" },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(resultText(result)).toContain("en:US");
  });
});

describe("web_search batch queries", () => {
  it("runs queries and keeps order in the batch envelope", async () => {
    stub(
      (url) => url.includes("html.duckduckgo.com"),
      () =>
        new Response(`<html><body><div class="no-results">No results found</div></body></html>`, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
    );
    const { captured } = await registerAndCapture();
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { queries: ["first", "second"] },
      undefined,
      undefined,
      createMockCtx(),
    );
    const details = result?.details as BatchSearchDetails;
    expect(details.batch).toBe(true);
    expect(details.backend).toBe("duckduckgo");
    expect(details.queryCount).toBe(2);
    expect(details.queries.map((entry) => entry.query)).toEqual(["first", "second"]);
    expect(resultText(result)).toContain('No results found for "first".');
  });

  it("keeps partial results when one query fails and rejects when all fail", async () => {
    mkdirSync(MODULES_DIR, { recursive: true });
    writeFileSync(
      join(MODULES_DIR, "flaky.js"),
      `export default {
        name: "flaky",
        label: "Flaky",
        search: {
          filters: { supportedKeys: ["recency", "includeDomains"] },
          async run(query, context) {
            if (query === "bad") throw new Error("boom");
            return { results: [{ title: query, url: "https://example.com/" + query, snippet: context.filters.recency ?? "" }] };
          },
        },
      };`,
    );
    writeConfig({ provider: "flaky" });
    const { captured } = await registerAndCapture();
    const partial = await searchTool(captured)?.execute?.(
      "tc",
      { queries: ["good", "bad"], recency: "day" },
      undefined,
      undefined,
      createMockCtx(),
    );
    const partialDetails = partial?.details as BatchSearchDetails;
    expect(partialDetails.resultCount).toBe(1);
    expect(partialDetails.queries[0]).toMatchObject({ query: "good", status: "ok" });
    expect(partialDetails.queries[1]).toMatchObject({
      query: "bad",
      status: "error",
      error: "boom",
    });
    expect(resultText(partial)).toContain("Search failed");

    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { queries: ["bad", "bad"] },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/All queries failed/);
  });

  it("validates query/queries exclusivity", async () => {
    const { captured } = await registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "x", queries: ["y"] },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/either query or queries/);
    await expect(
      searchTool(captured)?.execute?.("tc", {}, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/Provide query or queries/);
  });

  it("trims queries and rejects blank input before any provider runs", async () => {
    mkdirSync(MODULES_DIR, { recursive: true });
    writeFileSync(
      join(MODULES_DIR, "trim.js"),
      `export default {
        name: "trim",
        label: "Trim",
        search: {
          async run(query, context) {
            return { results: [{ title: query, url: "https://example.com/", snippet: String(context.maxResults) }] };
          },
        },
      };`,
    );
    writeConfig({ provider: "trim" });
    const { captured } = await registerAndCapture();
    const trimmed = await searchTool(captured)?.execute?.(
      "tc",
      { query: "  pi  ", max_results: 2.9 },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(trimmed?.details).toMatchObject({
      query: "pi",
      results: [{ title: "pi", snippet: "2" }],
    });

    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "   " },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/must not be empty/);
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { queries: ["ok", "  "] },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/non-empty strings/);
  });

  it("truncates custom provider results per query and validates kept rows", async () => {
    mkdirSync(MODULES_DIR, { recursive: true });
    writeFileSync(
      join(MODULES_DIR, "many.js"),
      `export default {
        name: "many",
        label: "Many",
        search: {
          async run(query) {
            return {
              results: [
                ...[1, 2, 3].map((n) => ({ title: query + n, url: "https://example.com/" + n, snippet: "s" })),
                { title: 7, url: "https://example.com/bad", snippet: "s" },
              ],
            };
          },
        },
      };`,
    );
    writeConfig({ provider: "many" });
    const { captured } = await registerAndCapture();

    const single = await searchTool(captured)?.execute?.(
      "tc",
      { query: "a", max_results: 2 },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect((single!.details as SearchDetails).results).toHaveLength(2);

    const batch = await searchTool(captured)?.execute?.(
      "tc",
      { queries: ["a", "b"], max_results: 1 },
      undefined,
      undefined,
      createMockCtx(),
    );
    const batchDetails = batch?.details as BatchSearchDetails;
    expect(batchDetails.queries).toMatchObject([
      { status: "ok", resultCount: 1 },
      { status: "ok", resultCount: 1 },
    ]);
    expect(batchDetails.queries.map((q) => (q.status === "ok" ? q.results?.length : null))).toEqual(
      [1, 1],
    );

    writeFileSync(
      join(MODULES_DIR, "bad.js"),
      `export default {
        name: "bad",
        label: "Bad",
        search: { async run() { return { results: [{ title: "T", url: 7, snippet: "s" }] }; } },
      };`,
    );
    writeConfig({ provider: "bad" });
    const { captured: badCaptured } = await registerAndCapture();
    await expect(
      searchTool(badCaptured)?.execute?.(
        "tc",
        { query: "x", max_results: 1 },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/url is not a string/);
  });

  it("keeps single-query details unchanged", async () => {
    const { captured } = await registerAndCapture();
    stub(
      (url) => url.includes("html.duckduckgo.com"),
      () =>
        new Response(`<html><body><div class="no-results">No results found</div></body></html>`, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
    );
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { query: "x" },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(result?.details as SearchDetails).toEqual({
      query: "x",
      backend: "duckduckgo",
      resultCount: 0,
    });
  });
});

describe("web_search filter policies", () => {
  it("runs a custom provider's validate policy before the provider and passes a copy", async () => {
    mkdirSync(MODULES_DIR, { recursive: true });
    writeFileSync(
      join(MODULES_DIR, "gated.js"),
      `let runs = 0;
      export default {
        name: "gated",
        label: "Gated",
        search: {
          filters: {
            supportedKeys: ["region", "includeDomains"],
            validate(filters) {
              if (filters.region?.toLowerCase() === "xx") return 'does not support region code "xx".';
              filters.includeDomains?.push("mutated.example");
              return undefined;
            },
          },
          async run(query, context) {
            runs += 1;
            return { results: [{ title: query, url: "https://example.com/", snippet: context.filters.includeDomains?.join(",") ?? "" }] };
          },
        },
      };`,
    );
    writeConfig({ provider: "gated" });
    const { captured } = await registerAndCapture();

    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "pi", region: "xx" },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow('Provider "gated" does not support region code "xx".');

    const result = await searchTool(captured)?.execute?.(
      "tc",
      { query: "pi", include_domains: ["example.com"] },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(resultText(result)).toContain("example.com");
    expect(resultText(result)).not.toContain("mutated.example");
  });

  it("rejects non-string and thrown validate results as call-boundary contract errors", async () => {
    mkdirSync(MODULES_DIR, { recursive: true });
    writeConfig({ provider: "badcheck" });
    writeFileSync(
      join(MODULES_DIR, "badcheck.js"),
      `export default {
        name: "badcheck",
        label: "Bad Check",
        search: {
          filters: { supportedKeys: ["region"], validate() { return true; } },
          async run() { return { results: [] }; },
        },
      };`,
    );
    const brokenLoad = await registerAndCapture();
    await expect(
      searchTool(brokenLoad.captured)?.execute?.(
        "tc",
        { query: "pi", region: "us" },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow('Provider "badcheck" filter validation must return a string or undefined');

    writeFileSync(
      join(MODULES_DIR, "badcheck.js"),
      `export default {
        name: "badcheck",
        label: "Bad Check",
        search: {
          filters: { supportedKeys: ["region"], validate() { throw new Error("boom"); } },
          async run() { return { results: [] }; },
        },
      };`,
    );
    const throwingLoad = await registerAndCapture();
    await expect(
      searchTool(throwingLoad.captured)?.execute?.(
        "tc",
        { query: "pi", region: "us" },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(
      'Provider "badcheck" filter validation must return a string or undefined, not throw',
    );

    writeFileSync(
      join(MODULES_DIR, "badcheck.js"),
      `export default {
        name: "badcheck",
        label: "Bad Check",
        search: {
          filters: { supportedKeys: ["region"], async validate() { throw new Error("async boom"); } },
          async run() { return { results: [] }; },
        },
      };`,
    );
    const asyncLoad = await registerAndCapture();
    await expect(
      searchTool(asyncLoad.captured)?.execute?.(
        "tc",
        { query: "pi", region: "us" },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(
      'Provider "badcheck" filter validation must return a string or undefined synchronously',
    );
  });

  it("checks unsupported built-in filters in canonical host order", async () => {
    writeConfig({ provider: "duckduckgo" });
    const sent = stub(
      (url) => url.includes("html.duckduckgo.com"),
      () => new Response("", { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        {
          query: "q",
          include_domains: ["example.com"],
          recency: "day",
          region: "us",
        },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/Provider "duckduckgo" does not support recency filtering/);
    expect(sent).toHaveLength(0);
  });
});
