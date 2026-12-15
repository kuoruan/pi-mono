import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { providerModulesDir } from "#src/catalog/custom.ts";
import type { BatchSearchDetails, SearchDetails } from "#src/tools/web-search.ts";

import {
  createMockCtx,
  registerAndCapture,
  resultText,
  useProviderServer,
  writeConfig,
} from "./support/index.ts";
import { resetTransport } from "./support/transport.ts";

const { stub } = useProviderServer();
const MODULES_DIR = providerModulesDir();

function searchTool(captured: ReturnType<typeof registerAndCapture>["captured"]) {
  return captured.tools.get("web_search");
}

beforeEach(() => {
  resetTransport();
  rmSync(MODULES_DIR, { recursive: true, force: true });
});

describe("web_search filters", () => {
  it("maps recency and domain filters to Tavily's native fields", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    const sent = stub(
      (url) => url.includes("api.tavily.com/search"),
      () => HttpResponse.json({ results: [] }),
    );
    const { captured } = registerAndCapture();
    await searchTool(captured)?.execute?.(
      "tc",
      {
        query: "pi",
        recency: "week",
        include_domains: ["Example.com", "docs.example.com"],
        exclude_domains: ["spam.example.com"],
      },
      undefined as never,
      undefined as never,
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
    const { captured } = registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "pi", include_domains: ["example.com"] },
        undefined as never,
        undefined as never,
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
    const { captured } = registerAndCapture();
    await searchTool(captured)?.execute?.(
      "tc",
      { query: "pi", recency: "month" },
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    const url = new URL(sent[0]?.url ?? "");
    expect(url.searchParams.get("freshness")).toBe("pm");
  });

  it("rejects malformed domains before the provider runs", async () => {
    const { captured } = registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "pi", include_domains: ["https://example.com/path"] },
        undefined as never,
        undefined as never,
        createMockCtx(),
      ),
    ).rejects.toThrow(/Invalid domain/);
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
    const { captured } = registerAndCapture();
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { queries: ["first", "second"] },
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    const details = result?.details as BatchSearchDetails;
    expect(details.batch).toBe(true);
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
        searchFeatures: { recency: true, includeDomains: true },
        async search(query, context) {
          if (query === "bad") throw new Error("boom");
          return { results: [{ title: query, url: "https://example.com/" + query, snippet: context.recency ?? "" }] };
        },
      };`,
    );
    writeConfig({ provider: "flaky" });
    const { captured } = registerAndCapture();
    const partial = await searchTool(captured)?.execute?.(
      "tc",
      { queries: ["good", "bad"], recency: "day" },
      undefined as never,
      undefined as never,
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
        undefined as never,
        undefined as never,
        createMockCtx(),
      ),
    ).rejects.toThrow(/All queries failed/);
  });

  it("validates query/queries exclusivity", async () => {
    const { captured } = registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "x", queries: ["y"] },
        undefined as never,
        undefined as never,
        createMockCtx(),
      ),
    ).rejects.toThrow(/either query or queries/);
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        {},
        undefined as never,
        undefined as never,
        createMockCtx(),
      ),
    ).rejects.toThrow(/Provide query or queries/);
  });

  it("keeps single-query details unchanged", async () => {
    const { captured } = registerAndCapture();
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
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    expect(result?.details as SearchDetails).toEqual({
      query: "x",
      backend: "duckduckgo",
      resultCount: 0,
    });
  });
});
