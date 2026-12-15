import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SearchRecency } from "#src/catalog/types.ts";
import { getConfigPath } from "#src/config/config.ts";
import type { SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import { type Sent, useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";

const CONFIG_PATH = getConfigPath();
const { stub, stubJson } = useProviderServer();
const FIXED_NOW = Date.parse("2026-01-15T12:00:00Z");

type Captured = Awaited<ReturnType<typeof registerAndCapture>>["captured"];

interface SearchArgs {
  query: string;
  max_results?: number;
  recency?: SearchRecency;
  include_domains?: string[];
  exclude_domains?: string[];
  language?: string;
  region?: string;
}

async function search(captured: Captured, args: SearchArgs): Promise<SearchDetails> {
  const result = await captured.tools
    .get("web_search")
    ?.execute?.("tc", args, undefined, undefined, createMockCtx());
  return (result as unknown as { details: SearchDetails }).details;
}

function bodyOf(sent: readonly Sent[]): Record<string, unknown> {
  return JSON.parse(sent[0]?.body ?? "{}");
}

interface ProviderSearchSetup {
  sent: Sent[];
  captured: Captured;
}

async function setupProviderSearch(
  provider: string,
  matcher: (url: string) => boolean,
  reply: unknown,
): Promise<ProviderSearchSetup> {
  writeConfig({ provider });
  const sent = stubJson(matcher, reply);
  const captured = (await registerAndCapture()).captured;
  return { sent, captured };
}

/** Freezes `Date.now()` without touching timers used by msw. */
function freezeNow(): void {
  vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW);
}

beforeEach(() => {
  rmSync(CONFIG_PATH, { force: true });
  process.env.FASTCRW_API_KEY = "fastcrw-key";
  process.env.FIRECRAWL_API_KEY = "firecrawl-key";
  process.env.PERPLEXITY_API_KEY = "perplexity-key";
  process.env.PARALLEL_API_KEY = "parallel-key";
  process.env.LINKUP_API_KEY = "linkup-key";
  process.env.KAGI_API_KEY = "kagi-key";
  process.env.JINA_API_KEY = "jina-key";
  process.env.MOONSHOT_API_KEY = "kimi-key";
  process.env.ZAI_API_KEY = "zai-key";
  process.env.QIANFAN_API_KEY = "baidu-key";
  process.env.DOUBAO_API_KEY = "doubao-key";
  process.env.BRAVE_SEARCH_API_KEY = "brave-key";
  process.env.SERPER_API_KEY = "serper-key";
  process.env.YOUCOM_API_KEY = "you-key";
  process.env.SEARXNG_URL = "http://localhost:8080";
  process.env.TAVILY_API_KEY = "tavily-key";
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.SEARXNG_URL;
});

describe("search filters across providers", () => {
  it("maps FastCRW native fields", async () => {
    const { sent, captured } = await setupProviderSearch(
      "fastcrw",
      (url) => url.includes("api.fastcrw.com/v1/search"),
      {
        success: true,
        data: [],
      },
    );
    await search(captured, {
      query: "q",
      max_results: 5,
      recency: "week",
      include_domains: ["example.com"],
      exclude_domains: ["spam.example.com"],
      language: "ZH",
    });
    expect(bodyOf(sent)).toEqual({
      query: "q",
      limit: 5,
      tbs: "qdr:w",
      includeDomains: ["example.com"],
      excludeDomains: ["spam.example.com"],
      lang: "zh",
    });
  });

  it("maps Firecrawl country and refuses combined include/exclude before requesting", async () => {
    const { sent, captured } = await setupProviderSearch(
      "firecrawl",
      (url) => url.includes("api.firecrawl.dev/v2/search"),
      {
        success: true,
        data: { web: [] },
      },
    );
    await search(captured, {
      query: "q",
      recency: "day",
      exclude_domains: ["spam.example.com"],
      region: "de",
    });
    expect(bodyOf(sent)).toEqual({
      query: "q",
      limit: 5,
      tbs: "qdr:d",
      excludeDomains: ["spam.example.com"],
      country: "DE",
    });

    await expect(
      search(captured, {
        query: "q",
        include_domains: ["example.com"],
        exclude_domains: ["spam.example.com"],
      }),
    ).rejects.toThrow(/cannot use include_domains and exclude_domains together/);
    expect(sent).toHaveLength(1);
  });

  it("maps Perplexity date, domain, language, and country filters", async () => {
    const { sent, captured } = await setupProviderSearch(
      "perplexity",
      (url) => url.includes("api.perplexity.ai/search"),
      { results: [] },
    );
    await search(captured, {
      query: "q",
      max_results: 3,
      recency: "day",
      include_domains: ["example.com"],
      exclude_domains: ["spam.example.com"],
      language: "FR",
      region: "us",
    });
    expect(bodyOf(sent)).toEqual({
      query: "q",
      max_results: 3,
      search_recency_filter: "day",
      search_domain_filter: ["example.com", "-spam.example.com"],
      search_language_filter: ["fr"],
      country: "US",
    });
  });

  it("maps Parallel source policy and location under advanced_settings", async () => {
    freezeNow();
    const { sent, captured } = await setupProviderSearch(
      "parallel",
      (url) => url.includes("api.parallel.ai/v1/search"),
      { results: [] },
    );
    await search(captured, {
      query: "q",
      recency: "month",
      include_domains: ["example.com"],
      exclude_domains: ["spam.example.com"],
      region: "gb",
    });
    expect(bodyOf(sent)).toEqual({
      search_queries: ["q"],
      advanced_settings: {
        max_results: 5,
        source_policy: {
          include_domains: ["example.com"],
          exclude_domains: ["spam.example.com"],
          after_date: "2025-12-16",
        },
        location: "gb",
      },
    });
  });

  it("maps Linkup date and domain filters", async () => {
    freezeNow();
    const { sent, captured } = await setupProviderSearch(
      "linkup",
      (url) => url.includes("api.linkup.so/v1/search"),
      { results: [] },
    );
    await search(captured, {
      query: "q",
      recency: "week",
      include_domains: ["example.com"],
      exclude_domains: ["spam.example.com"],
    });
    expect(bodyOf(sent)).toEqual({
      q: "q",
      depth: "standard",
      outputType: "searchResults",
      maxResults: 5,
      fromDate: "2026-01-08",
      includeDomains: ["example.com"],
      excludeDomains: ["spam.example.com"],
    });
  });

  it("maps Kagi date and region filters", async () => {
    freezeNow();
    const { sent, captured } = await setupProviderSearch(
      "kagi",
      (url) => url.includes("kagi.com/api/v1/search"),
      {
        data: { search: [] },
      },
    );
    await search(captured, { query: "q", recency: "day", region: "us" });
    expect(bodyOf(sent)).toEqual({
      query: "q",
      limit: 5,
      filters: { after: "2026-01-14", region: "US" },
    });
  });

  it("maps Jina single site, language, and region query parameters", async () => {
    const { sent, captured } = await setupProviderSearch(
      "jina",
      (url) => url.includes("s.jina.ai/"),
      {
        data: [],
      },
    );
    await search(captured, {
      query: "q",
      max_results: 4,
      include_domains: ["example.com"],
      language: "zh",
      region: "cn",
    });
    const url = new URL(sent[0]?.url ?? "");
    expect(url.searchParams.getAll("site")).toEqual(["example.com"]);
    expect(url.searchParams.get("num")).toBe("4");
    expect(url.searchParams.get("hl")).toBe("zh-cn");
    expect(url.searchParams.get("gl")).toBe("cn");

    await expect(
      search(captured, { query: "q", include_domains: ["a.com", "b.com"] }),
    ).rejects.toThrow(/at most one include_domains entry/);
    expect(sent).toHaveLength(1);
  });

  it("switches Kimi to Search Pro and rejects more than five included domains", async () => {
    freezeNow();
    const { sent, captured } = await setupProviderSearch(
      "kimi",
      (url) => url.includes("api.moonshot.ai/v1/tools/search_pro"),
      {
        search_results: [
          {
            title: "Kimi Pro",
            url: "https://example.com/pro",
            snippet: "pro snippet",
            chunks: [{ text: "chunk body", score: 1 }],
          },
        ],
      },
    );
    const details = await search(captured, {
      query: "q",
      recency: "week",
      include_domains: ["example.com", "docs.example.com"],
    });
    expect(details.results).toEqual([
      { title: "Kimi Pro", url: "https://example.com/pro", snippet: "pro snippet" },
    ]);
    expect(bodyOf(sent)).toEqual({
      text_query: "q",
      limit: 5,
      sites: ["example.com", "docs.example.com"],
      time_window: { start: "2026-01-08", end: "2026-01-15" },
    });

    await expect(
      search(captured, {
        query: "q",
        include_domains: ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"],
      }),
    ).rejects.toThrow(/at most 5 include_domains entries/);
    expect(sent).toHaveLength(1);
  });

  it("rejects Z.AI filters before requesting because its default engine does not document them", async () => {
    const { sent, captured } = await setupProviderSearch(
      "zai",
      (url) => url.includes("api.z.ai/api/paas/v4/web_search"),
      {
        search_result: [],
      },
    );

    await expect(search(captured, { query: "q", recency: "month" })).rejects.toThrow(
      /Provider "zai" does not support recency filtering/,
    );
    await expect(
      search(captured, { query: "q", include_domains: ["example.com"] }),
    ).rejects.toThrow(/Provider "zai" does not support include_domains filtering/);
    expect(sent).toHaveLength(0);
  });

  it("maps Baidu date range, site match, and blocked websites", async () => {
    freezeNow();
    const { sent, captured } = await setupProviderSearch(
      "baidu",
      (url) => url.includes("qianfan.baidubce.com/v2/ai_search/web_search"),
      {
        references: [],
      },
    );
    await search(captured, {
      query: "q",
      recency: "year",
      include_domains: ["example.com"],
      exclude_domains: ["spam.example.com"],
    });
    expect(bodyOf(sent)).toEqual({
      messages: [{ role: "user", content: "q" }],
      search_source: "baidu_search_v2",
      resource_type_filter: [{ type: "web", top_k: 5 }],
      search_filter: {
        match: { site: ["example.com"] },
        range: {
          page_time: { gte: "2025-01-15", lte: "2026-01-15" },
        },
      },
      block_websites: ["spam.example.com"],
    });
  });

  it("maps Doubao Pipe-separated sites and time range and rejects too many blocked hosts", async () => {
    const { sent, captured } = await setupProviderSearch(
      "doubao",
      (url) => url.includes("open.feedcoopapi.com/search_api/web_search"),
      {
        Result: { WebResults: [] },
      },
    );
    await search(captured, {
      query: "q",
      recency: "day",
      include_domains: ["example.com", "docs.example.com"],
      exclude_domains: ["spam.example.com"],
    });
    expect(bodyOf(sent)).toEqual({
      Query: "q",
      SearchType: "web",
      Count: 5,
      TimeRange: "OneDay",
      Filter: {
        Sites: "example.com|docs.example.com",
        BlockHosts: "spam.example.com",
      },
    });

    await search(captured, { query: "q", recency: "week" });
    expect(JSON.parse(sent[1]?.body ?? "{}")).toEqual({
      Query: "q",
      SearchType: "web",
      Count: 5,
      TimeRange: "OneWeek",
    });

    await expect(
      search(captured, {
        query: "q",
        exclude_domains: ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"],
      }),
    ).rejects.toThrow(/at most 5 exclude_domains entries/);
    expect(sent).toHaveLength(2);
  });

  it("maps Brave language and country query parameters", async () => {
    const { sent, captured } = await setupProviderSearch(
      "brave",
      (url) => url.includes("api.search.brave.com"),
      {
        web: { results: [] },
      },
    );
    await search(captured, {
      query: "q",
      recency: "week",
      language: "zh",
      region: "us",
    });
    const url = new URL(sent[0]?.url ?? "");
    expect(url.searchParams.get("freshness")).toBe("pw");
    expect(url.searchParams.get("search_lang")).toBe("zh-hans");
    expect(url.searchParams.get("country")).toBe("US");

    await search(captured, { query: "q", language: "ja" });
    expect(new URL(sent[1]?.url ?? "").searchParams.get("search_lang")).toBe("jp");
  });

  it("maps Serper language and country fields", async () => {
    const { sent, captured } = await setupProviderSearch(
      "serper",
      (url) => url.includes("google.serper.dev/search"),
      { organic: [] },
    );
    await search(captured, {
      query: "q",
      recency: "month",
      language: "zh",
      region: "de",
    });
    expect(bodyOf(sent)).toEqual({
      q: "q",
      num: 5,
      tbs: "qdr:m",
      hl: "zh-cn",
      gl: "de",
    });
  });

  it("maps SearXNG language and time_range", async () => {
    const { sent, captured } = await setupProviderSearch(
      "searxng",
      (url) => url.includes("localhost:8080/search"),
      { results: [] },
    );
    await search(captured, { query: "q", recency: "day", language: "ja" });
    const url = new URL(sent[0]?.url ?? "");
    expect(url.searchParams.get("time_range")).toBe("day");
    expect(url.searchParams.get("language")).toBe("ja");
  });

  it("maps You.com freshness, domains, language, and country", async () => {
    const { sent, captured } = await setupProviderSearch(
      "youcom",
      (url) => url.includes("ydc-index.io/v1/search"),
      {
        results: { web: [] },
      },
    );
    await search(captured, {
      query: "q",
      recency: "week",
      include_domains: ["example.com"],
      exclude_domains: ["spam.example.com"],
      language: "fr",
      region: "ch",
    });
    expect(bodyOf(sent)).toEqual({
      query: "q",
      count: 5,
      freshness: "week",
      include_domains: ["example.com"],
      exclude_domains: ["spam.example.com"],
      language: "FR",
      country: "CH",
    });
  });

  it("rejects a chain provider's filter limit before any provider requests", async () => {
    writeConfig({ provider: { search: ["tavily", "kimi"] } });
    const kimiSent = stubJson((url) => url.includes("api.moonshot.ai/v1/tools/search_pro"), {
      search_results: [],
    });
    const tavilySent = stubJson((url) => url.includes("api.tavily.com/search"), { results: [] });
    const { captured } = await registerAndCapture();

    const error = await search(captured, {
      query: "q",
      include_domains: ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"],
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      category: "invalid-request",
      message: expect.stringMatching(/at most 5 include_domains entries/),
    });
    expect(kimiSent).toHaveLength(0);
    expect(tavilySent).toHaveLength(0);
  });

  it("rejects You.com language codes its API cannot represent before requesting", async () => {
    const { sent, captured } = await setupProviderSearch(
      "youcom",
      (url) => url.includes("ydc-index.io/v1/search"),
      {
        results: { web: [] },
      },
    );

    await expect(search(captured, { query: "q", language: "zh" })).rejects.toThrow(
      /Provider "youcom" does not support language code "zh"/,
    );
    expect(sent).toHaveLength(0);
  });

  it("rejects unsupported Portuguese language code for You.com before requesting", async () => {
    const { sent, captured } = await setupProviderSearch(
      "youcom",
      (url) => url.includes("ydc-index.io/v1/search"),
      {
        results: { web: [] },
      },
    );

    await expect(search(captured, { query: "q", language: "pt" })).rejects.toThrow(
      /Provider "youcom" does not support language code "pt"/,
    );
    expect(sent).toHaveLength(0);
  });

  it("validates language/region format and rejects undeclared capabilities before requests", async () => {
    writeConfig({ provider: "duckduckgo" });
    const sent = stub(
      (url) => url.includes("html.duckduckgo.com"),
      () => new Response("", { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await expect(search(captured, { query: "q", language: "english" })).rejects.toThrow(
      /Invalid language/,
    );
    await expect(search(captured, { query: "q", region: "usa" })).rejects.toThrow(/Invalid region/);
    await expect(search(captured, { query: "q", language: "en" })).rejects.toThrow(
      /Provider "duckduckgo" does not support language filtering/,
    );
    await expect(search(captured, { query: "q", region: "us" })).rejects.toThrow(
      /Provider "duckduckgo" does not support region filtering/,
    );
    expect(sent).toHaveLength(0);
  });
});
