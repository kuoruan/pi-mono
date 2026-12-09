import type {
  ProviderCredentials,
  ProviderMeta,
  ProviderRuntime,
  SearchContext,
  SearchProvider,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { stripTrailingSlashes } from "#src/support/base-url.ts";
import { capErrorBody, createVendorRequest, parseJsonBody } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { toSearchResults } from "#src/support/search-result.ts";

export const SEARXNG_DEFAULT_URL = "http://localhost:8080";
const SEARXNG_API_KEY_ENV_VAR = "SEARXNG_API_KEY";
const SEARXNG_URL_ENV_VAR = "SEARXNG_URL";

// SearXNG search API knobs (per https://docs.searxng.org/dev/search_api.html).
const SEARXNG_SEARCH_PATH = "/search";
const SEARXNG_FORMAT_JSON = "json";
const SEARXNG_SAFESEARCH_OFF = "0"; // 0/1/2 = none/moderate/strict

export const SEARXNG_PROVIDER_META: ProviderMeta = {
  name: "searxng",
  label: "SearXNG",
  capabilities: { search: true, fetch: false },
  connection: {
    apiKey: { required: false, env: [SEARXNG_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [SEARXNG_URL_ENV_VAR], default: SEARXNG_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new SearxngProvider({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl ?? "",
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

function hintForSearchStatus(status: number): string {
  if (status === 401) {
    return ` (the SearXNG instance's reverse-proxy rejected the Bearer token; check ${SEARXNG_API_KEY_ENV_VAR} or apiKeys.searxng)`;
  }
  if (status === 403) {
    return " (the SearXNG instance may have JSON output disabled; enable 'json' under 'search.formats' in its settings.yml)";
  }
  return "";
}

interface SearxngProviderOptions {
  apiKey?: string;
  baseUrl: string;
  headers?: Readonly<Record<string, string>>;
  proxy?: ProxySetting;
}

export class SearxngProvider implements SearchProvider {
  readonly name = SEARXNG_PROVIDER_META.name;
  readonly label = SEARXNG_PROVIDER_META.label;
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly request;

  constructor(options: SearxngProviderOptions) {
    this.apiKey = options.apiKey?.trim() || undefined;
    const trimmed = stripTrailingSlashes(options.baseUrl?.trim() ?? "");
    this.baseUrl = trimmed;
    this.request = createVendorRequest(options.headers, options.proxy);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(this.buildSearchUrl(query), {
      method: "GET",
      headers: this.buildAuthHeaders(),
      signal,
    });
    if (!res.ok) throw await this.searchApiError(res);
    const raw = await parseJsonBody<SearxngRawResponse>(res, this.label, "Search");
    return { results: normalizeSearxngResults(raw, maxResults) };
  }

  private buildSearchUrl(query: string): string {
    const url = new URL(`${this.baseUrl}${SEARXNG_SEARCH_PATH}`);
    url.searchParams.set("q", query);
    url.searchParams.set("format", SEARXNG_FORMAT_JSON);
    url.searchParams.set("safesearch", SEARXNG_SAFESEARCH_OFF);
    return url.toString();
  }

  private buildAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  private async searchApiError(res: Response): Promise<Error> {
    const body = await res.text();
    return new Error(
      `${this.label} Search API error (${res.status})${hintForSearchStatus(res.status)}: ${capErrorBody(body)}`,
    );
  }
}
