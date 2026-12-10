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

// The search API's key-auth endpoint; the IAM-signed gateway is a second host
// and is not wired.
const DOUBAO_API_URL = "https://open.feedcoopapi.com/search_api";
const DOUBAO_API_KEY_ENV_VAR = "DOUBAO_API_KEY";

export const DOUBAO_PROVIDER_META: ProviderMeta = {
  name: "doubao",
  label: "Doubao",
  capabilities: { search: true, fetch: false },
  connection: { apiKey: { required: true, env: [DOUBAO_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new DoubaoProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

interface DoubaoRow {
  Title?: string;
  Url?: string;
  Snippet?: string;
  Summary?: string;
  Content?: string;
}

interface DoubaoSearchResponse {
  Result?: {
    WebResults?: DoubaoRow[];
  } | null;
}

/**
 * Maps the vendor's rows onto the tool's shape.
 *
 * @param rows - The rows the vendor returned.
 * @returns One result per row, in order.
 */
function normalizeDoubaoResults(rows: DoubaoRow[]): SearchResult[] {
  // The vendor documents `Snippet` as list-only and `Summary` as the passage
  // meant for a model; `Content` is the page body.
  return toSearchResults(rows, (row) => ({
    title: row.Title,
    url: row.Url,
    snippet: row.Summary || row.Snippet || row.Content,
  }));
}

/**
 * ByteDance's Doubao Search, API-key mode. It also offers a page-fetch
 * endpoint, but its response contract is not published in the reference this
 * adapter was written against, so only search is wired.
 */
export class DoubaoProvider extends VendorBackedProvider implements SearchProvider {
  readonly name = DOUBAO_PROVIDER_META.name;
  readonly label = DOUBAO_PROVIDER_META.label;

  /**
   * @param query - The search query.
   * @param context - The requested result count and cancellation.
   * @returns The results the tool reports.
   */
  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${DOUBAO_API_URL}/web_search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      // The request fields are PascalCase on this API.
      body: JSON.stringify({ Query: query, SearchType: "web", Count: maxResults }),
      signal,
    });

    const raw = await readApiJson<DoubaoSearchResponse>(res, this.label, "Search");
    return { results: normalizeDoubaoResults(raw.Result?.WebResults ?? []) };
  }
}
