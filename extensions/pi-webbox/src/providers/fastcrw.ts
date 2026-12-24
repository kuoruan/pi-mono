import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchFilters,
  SearchResponse,
} from "#src/catalog/types.ts";
import {
  providerApiKey,
  providerBaseUrl,
  providerRequest,
  toSearchResults,
} from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson, vendorFailure } from "#src/support/http.ts";

export const FASTCRW_DEFAULT_URL = "https://api.fastcrw.com";
const FASTCRW_API_KEY_ENV_VAR = "FASTCRW_API_KEY";
/** The vendor's own name for the same key; accepted so a CRW setup works as-is. */
const CRW_API_KEY_ENV_VAR = "CRW_API_KEY";
const FASTCRW_URL_ENV_VAR = "FASTCRW_URL";
const FASTCRW_PROVIDER_NAME = "fastcrw";
const FASTCRW_PROVIDER_LABEL = "FastCRW";

// CRW's API is versioned under /v1 on both the hosted API and a self-hosted
// instance, so the base URL is the instance root.
const CRW_SEARCH_PATH = "/v1/search";
const CRW_SCRAPE_PATH = "/v1/scrape";
const FASTCRW_TIME_RANGE: Record<NonNullable<SearchFilters["recency"]>, string> = {
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};

interface FastcrwSearchRow {
  title?: string;
  url?: string;
  snippet?: string;
  description?: string;
}

interface FastcrwSearchResponse {
  success?: boolean;
  /**
   * The hosted API puts the rows here directly; a self-hosted instance wraps
   * them as `{ results }`. Either documented result shape is read.
   */
  data?: FastcrwSearchRow[] | { results?: FastcrwSearchRow[] };
  error?: string;
}

interface FastcrwScrapeResponse {
  success?: boolean;
  data?: {
    markdown?: string;
    plainText?: string;
    rawHtml?: string;
    metadata?: { title?: string };
  };
  error?: string;
}

/** What one `fetch` format asks CRW for, and where the answer lands. */
interface ScrapeFormat {
  /** The value for the request's `formats` array. */
  request: string;
  /** The `data` field the content comes back in. */
  field: "markdown" | "plainText" | "rawHtml";
  contentType: string;
}

// CRW has a format for each of ours, so nothing is approximated.
const SCRAPE_FORMATS: Record<FetchFormat, ScrapeFormat> = {
  text: { request: "plainText", field: "plainText", contentType: "text/plain" },
  markdown: { request: "markdown", field: "markdown", contentType: "text/markdown" },
  raw: { request: "rawHtml", field: "rawHtml", contentType: "text/html" },
};

/**
 * Reads the search rows out of either documented envelope.
 *
 * @param data - The response's `data` field.
 * @returns The rows, or none when the body carried none.
 */
function searchRows(data: FastcrwSearchResponse["data"]): FastcrwSearchRow[] {
  if (!data) return [];
  return Array.isArray(data) ? data : (data.results ?? []);
}

/**
 * The headers every request carries: JSON, plus the key when one resolved.
 *
 * @param apiKey - The resolved API key, if any.
 * @returns A fresh header map for one request.
 */
function fastcrwHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

export const FASTCRW_PROVIDER_META = {
  name: FASTCRW_PROVIDER_NAME,
  label: FASTCRW_PROVIDER_LABEL,
  connection: {
    // The default endpoint is the hosted API, where every call needs a key. A
    // self-hosted instance ignores the token it is sent, so a key is still
    // declared as required.
    apiKey: { required: true, env: [FASTCRW_API_KEY_ENV_VAR, CRW_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [FASTCRW_URL_ENV_VAR], default: FASTCRW_DEFAULT_URL },
  },
  headers: { api: true },
  search: {
    filters: {
      supportedKeys: ["recency", "includeDomains", "excludeDomains", "language"],
    },
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains, excludeDomains, language } = filters;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(`${baseUrl}${CRW_SEARCH_PATH}`, {
        method: "POST",
        headers: fastcrwHeaders(apiKey),
        body: JSON.stringify({
          query,
          limit: maxResults,
          ...(recency ? { tbs: FASTCRW_TIME_RANGE[recency] } : {}),
          ...(includeDomains?.length ? { includeDomains } : {}),
          ...(excludeDomains?.length ? { excludeDomains } : {}),
          ...(language ? { lang: language } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<FastcrwSearchResponse>(
        res,
        FASTCRW_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      if (raw.success === false)
        throw vendorFailure(FASTCRW_PROVIDER_LABEL, "Search", raw, "search failed");
      // `snippet` and `description` carry the same line; the
      // Firecrawl-compatible name is preferred.
      return {
        results: toSearchResults(searchRows(raw.data), (row) => ({
          title: row.title,
          url: row.url,
          snippet: row.snippet ?? row.description,
        })),
      };
    },
  },
  fetch: {
    async run(url: string, format: FetchFormat, context: FetchCallContext): Promise<FetchResponse> {
      const { signal } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const wants = SCRAPE_FORMATS[format];
      const res = await request(`${baseUrl}${CRW_SCRAPE_PATH}`, {
        method: "POST",
        headers: fastcrwHeaders(apiKey),
        body: JSON.stringify({ url, formats: [wants.request] }),
        signal,
      });

      const raw = await readApiJson<FastcrwScrapeResponse>(
        res,
        FASTCRW_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      if (!raw.success) throw vendorFailure(FASTCRW_PROVIDER_LABEL, "Fetch", raw, "scrape failed");

      const content = raw.data?.[wants.field];
      if (!content) throw emptyContentError(FASTCRW_PROVIDER_LABEL, url);

      return {
        text: content,
        title: raw.data?.metadata?.title || undefined,
        contentType: wants.contentType,
      };
    },
  },
} as const satisfies ProviderDefinition;
