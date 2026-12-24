import type { ProviderDefinition, SearchCallContext, SearchResponse } from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";
import { recencyDateWindow } from "#src/support/recency.ts";

const BAIDU_API_URL = "https://qianfan.baidubce.com/v2/ai_search";
const BAIDU_API_KEY_ENV_VAR = "QIANFAN_API_KEY";
const BAIDU_PROVIDER_NAME = "baidu";
const BAIDU_PROVIDER_LABEL = "Baidu";
// `top_k` for web results is 1–50 in the standard edition.
const BAIDU_MAX_RESULTS = 50;

interface BaiduRow {
  title?: string;
  url?: string;
  snippet?: string;
  content?: string;
}

interface BaiduSearchResponse {
  references?: BaiduRow[];
}

interface BaiduTimeRange {
  gte: string;
  lte: string;
}

interface BaiduSearchRange {
  page_time: BaiduTimeRange;
}

interface BaiduSearchMatch {
  site: readonly string[];
}

interface BaiduSearchFilter {
  match?: BaiduSearchMatch;
  range?: BaiduSearchRange;
}

/**
 * Baidu's own index through Qianfan's web search API. Qianfan also advertises a
 * separate page-fetch product, but its endpoint is not published in the
 * reference this adapter was written against, so only search is wired.
 */
export const BAIDU_PROVIDER_META = {
  name: BAIDU_PROVIDER_NAME,
  label: BAIDU_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [BAIDU_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: {
      supportedKeys: ["recency", "includeDomains", "excludeDomains"],
    },
    /**
     * @param query - The search query.
     * @param context - The search options, credentials and cancellation.
     * @returns The results the tool reports.
     */
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains, excludeDomains } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const searchFilter: BaiduSearchFilter = {};
      if (includeDomains?.length) searchFilter.match = { site: includeDomains };
      if (recency) {
        const window = recencyDateWindow(recency);
        searchFilter.range = { page_time: { gte: window.start, lte: window.end } };
      }
      const res = await request(`${BAIDU_API_URL}/web_search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          // The API takes the query as a one-turn message, not a bare string.
          messages: [{ role: "user", content: query }],
          search_source: "baidu_search_v2",
          resource_type_filter: [{ type: "web", top_k: Math.min(maxResults, BAIDU_MAX_RESULTS) }],
          ...(Object.keys(searchFilter).length ? { search_filter: searchFilter } : {}),
          ...(excludeDomains?.length ? { block_websites: excludeDomains } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<BaiduSearchResponse>(
        res,
        BAIDU_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      // `content` is a short body excerpt, not the page; the snippet is the
      // readable summary the API documents for a result list.
      return {
        results: toSearchResults(raw.references, (row) => ({
          title: row.title,
          url: row.url,
          snippet: row.snippet || row.content,
        })),
      };
    },
  },
} as const satisfies ProviderDefinition;
