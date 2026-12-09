import type {
  FetchContext,
  FetchFormat,
  FetchResponse,
  FullProvider,
  ProviderCredentials,
  ProviderMeta,
  ProviderRuntime,
  SearchContext,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { stripTrailingSlashes } from "#src/support/base-url.ts";
import { createVendorRequest, emptyContentError, readApiJson } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { toSearchResults } from "#src/support/search-result.ts";

export const FASTCRW_DEFAULT_URL = "https://api.fastcrw.com";
const FASTCRW_API_KEY_ENV_VAR = "FASTCRW_API_KEY";
/** The vendor's own name for the same key; accepted so a CRW setup works as-is. */
const CRW_API_KEY_ENV_VAR = "CRW_API_KEY";
const FASTCRW_URL_ENV_VAR = "FASTCRW_URL";

// CRW's API is versioned under /v1 on both the hosted API and a self-hosted
// instance, so the base URL is the instance root.
const CRW_SEARCH_PATH = "/v1/search";
const CRW_SCRAPE_PATH = "/v1/scrape";

export const FASTCRW_PROVIDER_META: ProviderMeta = {
  name: "fastcrw",
  label: "FastCRW",
  capabilities: { search: true, fetch: true },
  connection: {
    // The default endpoint is the hosted API, where every call needs a key. A
    // self-hosted instance ignores the token it is sent, so a key is still
    // declared as required.
    apiKey: { required: true, env: [FASTCRW_API_KEY_ENV_VAR, CRW_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [FASTCRW_URL_ENV_VAR], default: FASTCRW_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new FastcrwProvider({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl ?? "",
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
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
   * them as `{ results }`. Both shapes are documented, so both are read.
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
 * Maps CRW's result rows onto the tool's shape. `snippet` and `description`
 * carry the same line; the Firecrawl-compatible name is preferred.
 *
 * @param rows - The parsed rows.
 * @returns The results the tool reports.
 */
function normalizeFastcrwResults(rows: FastcrwSearchRow[]): SearchResult[] {
  return toSearchResults(rows, (row) => ({
    title: row.title,
    url: row.url,
    snippet: row.snippet ?? row.description,
  }));
}

/** Credentials resolved for this provider: the instance, and the key when one applies. */
interface FastcrwOptions {
  apiKey?: string;
  baseUrl: string;
  headers?: Readonly<Record<string, string>>;
  proxy?: ProxySetting;
}

export class FastcrwProvider implements FullProvider {
  readonly name = FASTCRW_PROVIDER_META.name;
  readonly label = FASTCRW_PROVIDER_META.label;

  private readonly baseUrl: string;
  private readonly request;

  /** @param options - The resolved base URL, key and configured headers. */
  constructor(private readonly options: FastcrwOptions) {
    this.baseUrl = stripTrailingSlashes(options.baseUrl);
    this.request = createVendorRequest(options.headers, options.proxy);
  }

  /**
   * The headers every request carries: JSON, plus the key when one resolved.
   *
   * @returns A fresh header map for one request.
   */
  private headers(): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.options.apiKey) headers.Authorization = `Bearer ${this.options.apiKey}`;
    return headers;
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${this.baseUrl}${CRW_SEARCH_PATH}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ query, limit: maxResults }),
      signal,
    });

    const raw = await readApiJson<FastcrwSearchResponse>(res, this.label, "Search");
    return { results: normalizeFastcrwResults(searchRows(raw.data)) };
  }

  async fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    const wants = SCRAPE_FORMATS[format];
    const res = await this.request(`${this.baseUrl}${CRW_SCRAPE_PATH}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ url, formats: [wants.request] }),
      signal,
    });

    const raw = await readApiJson<FastcrwScrapeResponse>(res, this.label, "Fetch");
    if (!raw.success) {
      throw new Error(`${this.label} Fetch API error: ${raw.error ?? "scrape failed"}`);
    }

    const content = raw.data?.[wants.field];
    if (!content) throw emptyContentError(this.label, url);

    return {
      text: content,
      title: raw.data?.metadata?.title || undefined,
      contentType: wants.contentType,
    };
  }
}
