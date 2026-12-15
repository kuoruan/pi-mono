import type {
  ProviderCredentials,
  ProviderMeta,
  ProviderRuntime,
  SearchContext,
  SearchProvider,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { BaseUrlProvider, toSearchResults } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

// Regional hosts serve the same path: `.io` is the default, `.com` the
// mainland one.
export const MINIMAX_DEFAULT_URL = "https://api.minimax.io";
const MINIMAX_API_PATH = "/v1/coding_plan/search";
// The search endpoint takes the Token Plan credential; an ordinary model key
// may be refused. `MINIMAX_API_KEY` is the vendor's general name and is read
// second, as a fallback after the Token Plan key.
const MINIMAX_KEY_ENV_VARS = ["MINIMAX_CODE_PLAN_KEY", "MINIMAX_API_KEY"] as const;
const MINIMAX_URL_ENV_VAR = "MINIMAX_BASE_URL";
// `count` is 1–10; the list is trimmed to the caller's size afterwards.
const MINIMAX_MAX_RESULTS = 10;

export const MINIMAX_PROVIDER_META: ProviderMeta = {
  name: "minimax",
  label: "MiniMax",
  capabilities: { search: true, fetch: false },
  connection: {
    apiKey: { required: true, env: MINIMAX_KEY_ENV_VARS },
    baseUrl: { required: true, env: [MINIMAX_URL_ENV_VAR], default: MINIMAX_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new MinimaxProvider({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

interface MinimaxRow {
  title?: string;
  link?: string;
  snippet?: string;
}

interface MinimaxSearchResponse {
  organic?: MinimaxRow[];
}

/**
 * Maps the vendor's rows onto the tool's shape.
 *
 * @param rows - The rows the vendor returned.
 * @returns One result per row, in order.
 */
function normalizeMinimaxResults(rows: MinimaxRow[]): SearchResult[] {
  return toSearchResults(rows, (row) => ({
    title: row.title,
    url: row.link,
    snippet: row.snippet,
  }));
}

/** MiniMax's web search: one JSON endpoint, results under `organic`. */
export class MinimaxProvider extends BaseUrlProvider implements SearchProvider {
  readonly name = MINIMAX_PROVIDER_META.name;
  readonly label = MINIMAX_PROVIDER_META.label;

  /**
   * @param query - The search query.
   * @param context - The requested result count and cancellation.
   * @returns The results the tool reports.
   */
  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${this.baseUrl}${MINIMAX_API_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ query, count: Math.min(maxResults, MINIMAX_MAX_RESULTS) }),
      signal,
    });

    const raw = await readApiJson<MinimaxSearchResponse>(res, this.label, "Search");
    // The API answers with more rows than `count` when it has them; the
    // caller's size is the contract.
    return { results: normalizeMinimaxResults(raw.organic ?? []).slice(0, maxResults) };
  }
}
