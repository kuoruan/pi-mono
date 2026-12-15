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
import { capErrorBody, parseJsonBody } from "#src/support/http.ts";

export const SEARXNG_DEFAULT_URL = "http://localhost:8080";
const SEARXNG_URL_ENV_VAR = "SEARXNG_URL";

// SearXNG search API knobs (per https://docs.searxng.org/dev/search_api.html).
const SEARXNG_SEARCH_PATH = "/search";
const SEARXNG_FORMAT_JSON = "json";
const SEARXNG_SAFESEARCH_OFF = "0"; // 0/1/2 = none/moderate/strict
// The common failures a self-hosted instance usually has, each stated once for the
// status that means it.
const SEARXNG_STATUS_HINTS = new Map<number, string>([
  [401, " (rejected by a reverse proxy; set its credential under headers.searxng.api)"],
  [403, " (JSON output disabled; enable 'json' under 'search.formats' in its settings.yml)"],
]);

export const SEARXNG_PROVIDER_META: ProviderMeta = {
  name: "searxng",
  label: "SearXNG",
  capabilities: { search: true, fetch: false },
  searchFeatures: { recency: true },
  connection: {
    baseUrl: { required: true, env: [SEARXNG_URL_ENV_VAR], default: SEARXNG_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new SearxngProvider({
      baseUrl: creds.baseUrl,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

interface SearxngRawResult {
  title?: string;
  url?: string;
  content?: string;
}

interface SearxngRawResponse {
  results?: SearxngRawResult[];
}

/**
 * Maps SearXNG's response onto the tool's result shape, keeping at most
 * `maxResults` entries.
 *
 * @param raw - The parsed response body.
 * @param maxResults - The requested result count.
 * @returns The results the tool reports.
 */
function normalizeSearxngResults(raw: SearxngRawResponse, maxResults: number): SearchResult[] {
  const rows = (raw.results ?? []).slice(0, maxResults);
  return toSearchResults(rows, (r) => ({ title: r.title, url: r.url, snippet: r.content }));
}

export class SearxngProvider extends BaseUrlProvider implements SearchProvider {
  readonly name = SEARXNG_PROVIDER_META.name;
  readonly label = SEARXNG_PROVIDER_META.label;

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(this.buildSearchUrl(query, context), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
    if (!res.ok) throw await this.searchApiError(res);
    const raw = await parseJsonBody<SearxngRawResponse>(res, this.label, "Search");
    return { results: normalizeSearxngResults(raw, maxResults) };
  }

  private buildSearchUrl(query: string, context: SearchContext): string {
    const url = new URL(`${this.baseUrl}${SEARXNG_SEARCH_PATH}`);
    url.searchParams.set("q", query);
    url.searchParams.set("format", SEARXNG_FORMAT_JSON);
    url.searchParams.set("safesearch", SEARXNG_SAFESEARCH_OFF);
    if (context.recency) url.searchParams.set("time_range", context.recency);
    return url.toString();
  }

  private async searchApiError(res: Response): Promise<Error> {
    const body = await res.text();
    return new Error(
      `${this.label} Search API error (${res.status})${SEARXNG_STATUS_HINTS.get(res.status) ?? ""}: ${capErrorBody(body)}`,
    );
  }
}
