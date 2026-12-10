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

const DEEPSEEK_API_URL = "https://api.deepseek.com";
const DEEPSEEK_API_KEY_ENV_VAR = "DEEPSEEK_API_KEY";
// The API's own ceiling: a larger `count` is refused rather than clamped.
const DEEPSEEK_MAX_RESULTS = 50;

export const DEEPSEEK_PROVIDER_META: ProviderMeta = {
  name: "deepseek",
  label: "DeepSeek",
  capabilities: { search: true, fetch: false },
  connection: { apiKey: { required: true, env: [DEEPSEEK_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new DeepSeekProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

/** One row of the search API's `results`, as the vendor names the fields. */
interface DeepSeekRow {
  title?: string;
  url?: string;
  snippet?: string;
  summary?: string;
}

interface DeepSeekSearchResponse {
  results?: DeepSeekRow[];
}

/**
 * Maps the vendor's rows onto the tool's shape.
 *
 * @param rows - The rows the vendor returned.
 * @returns One result per row, in order.
 */
function normalizeDeepSeekResults(rows: DeepSeekRow[]): SearchResult[] {
  // `summary` is the passage written for a model; `snippet` is the short one
  // for a result list, kept when no summary came back.
  return toSearchResults(rows, (row) => ({
    title: row.title,
    url: row.url,
    snippet: row.summary || row.snippet,
  }));
}

/**
 * DeepSeek's own search engine, through the Search API. It also offers a Fetch
 * API, but its response contract is not published in the reference this adapter
 * was written against, so only search is wired for now.
 */
export class DeepSeekProvider extends VendorBackedProvider implements SearchProvider {
  readonly name = DEEPSEEK_PROVIDER_META.name;
  readonly label = DEEPSEEK_PROVIDER_META.label;

  /**
   * @param query - The search query.
   * @param context - The requested result count and cancellation.
   * @returns The results the tool reports.
   */
  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${DEEPSEEK_API_URL}/v1/tools/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ query, count: Math.min(maxResults, DEEPSEEK_MAX_RESULTS) }),
      signal,
    });

    const raw = await readApiJson<DeepSeekSearchResponse>(res, this.label, "Search");
    return { results: normalizeDeepSeekResults(raw.results ?? []) };
  }
}
