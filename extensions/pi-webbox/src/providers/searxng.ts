import type { ProviderDefinition, SearchCallContext, SearchResponse } from "#src/catalog/types.ts";
import { providerBaseUrl, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { classifyHttpStatus, FetchError } from "#src/support/errors.ts";
import { capErrorBody, parseJsonBody, readErrorText } from "#src/support/http.ts";

export const SEARXNG_DEFAULT_URL = "http://localhost:8080";
const SEARXNG_URL_ENV_VAR = "SEARXNG_URL";
const SEARXNG_PROVIDER_NAME = "searxng";
const SEARXNG_PROVIDER_LABEL = "SearXNG";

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

interface SearxngRawResult {
  title?: string;
  url?: string;
  content?: string;
}

interface SearxngRawResponse {
  results?: SearxngRawResult[];
}

function buildSearchUrl(baseUrl: string, query: string, context: SearchCallContext): string {
  const url = new URL(`${baseUrl}${SEARXNG_SEARCH_PATH}`);
  url.searchParams.set("q", query);
  url.searchParams.set("format", SEARXNG_FORMAT_JSON);
  url.searchParams.set("safesearch", SEARXNG_SAFESEARCH_OFF);
  if (context.recency) url.searchParams.set("time_range", context.recency);
  if (context.language) url.searchParams.set("language", context.language);
  return url.toString();
}

async function searchApiError(res: Response): Promise<Error> {
  const body = await readErrorText(res);
  return new FetchError(
    classifyHttpStatus(res.status),
    `${SEARXNG_PROVIDER_LABEL} Search API error (${res.status})${SEARXNG_STATUS_HINTS.get(res.status) ?? ""}: ${capErrorBody(body)}`,
    { status: res.status },
  );
}

export const SEARXNG_PROVIDER_META = {
  name: SEARXNG_PROVIDER_NAME,
  label: SEARXNG_PROVIDER_LABEL,
  connection: {
    baseUrl: { required: true, env: [SEARXNG_URL_ENV_VAR], default: SEARXNG_DEFAULT_URL },
  },
  headers: { api: true },
  search: {
    features: {
      recency: true,
      language: true,
    },
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal } = context;
      const baseUrl = providerBaseUrl(context);
      const request = providerRequest(context);
      const res = await request(buildSearchUrl(baseUrl, query, context), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal,
      });
      if (!res.ok) throw await searchApiError(res);
      const raw = await parseJsonBody<SearxngRawResponse>(res, SEARXNG_PROVIDER_LABEL, "Search");
      return {
        results: toSearchResults(raw.results, (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.content,
        })).slice(0, maxResults),
      };
    },
  },
} as const satisfies ProviderDefinition;
