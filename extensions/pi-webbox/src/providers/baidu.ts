import type {
  ProviderCredentials,
  ProviderMeta,
  ProviderRuntime,
  SearchContext,
  SearchProvider,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { toSearchResults, VendorBackedProvider } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

const BAIDU_API_URL = "https://qianfan.baidubce.com/v2/ai_search";
const BAIDU_API_KEY_ENV_VAR = "QIANFAN_API_KEY";
// `top_k` for web results is 1–50 in the standard edition.
const BAIDU_MAX_RESULTS = 50;

export const BAIDU_PROVIDER_META: ProviderMeta = {
  name: "baidu",
  label: "Baidu",
  capabilities: { search: true, fetch: false },
  connection: { apiKey: { required: true, env: [BAIDU_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new BaiduProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

interface BaiduRow {
  title?: string;
  url?: string;
  snippet?: string;
  content?: string;
}

interface BaiduSearchResponse {
  references?: BaiduRow[];
}

/**
 * Maps the vendor's rows onto the tool's shape.
 *
 * @param rows - The rows the vendor returned.
 * @returns One result per row, in order.
 */
function normalizeBaiduResults(rows: BaiduRow[]): SearchResult[] {
  // `content` is a short body excerpt, not the page; the snippet is the
  // readable summary the API documents for a result list.
  return toSearchResults(rows, (row) => ({
    title: row.title,
    url: row.url,
    snippet: row.snippet || row.content,
  }));
}

/**
 * Baidu's own index through Qianfan's web search API. Qianfan also advertises a
 * separate page-fetch product, but its endpoint is not published in the
 * reference this adapter was written against, so only search is wired.
 */
export class BaiduProvider extends VendorBackedProvider implements SearchProvider {
  readonly name = BAIDU_PROVIDER_META.name;
  readonly label = BAIDU_PROVIDER_META.label;

  /**
   * @param query - The search query.
   * @param context - The requested result count and cancellation.
   * @returns The results the tool reports.
   */
  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${BAIDU_API_URL}/web_search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        // The API takes the query as a one-turn message, not a bare string.
        messages: [{ role: "user", content: query }],
        search_source: "baidu_search_v2",
        resource_type_filter: [{ type: "web", top_k: Math.min(maxResults, BAIDU_MAX_RESULTS) }],
      }),
      signal,
    });

    const raw = await readApiJson<BaiduSearchResponse>(res, this.label, "Search");
    return { results: normalizeBaiduResults(raw.references ?? []) };
  }
}
