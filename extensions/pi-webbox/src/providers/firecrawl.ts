import type {
  FetchContext,
  FetchFormat,
  FetchResponse,
  FullProvider,
  ProviderCredentials,
  ProviderRuntime,
  SearchContext,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { stripTrailingSlashes } from "#src/support/base-url.ts";
import { createVendorRequest, emptyContentError, readApiJson } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { toSearchResults } from "#src/support/search-result.ts";

export const FIRECRAWL_DEFAULT_URL = "https://api.firecrawl.dev";
const FIRECRAWL_API_KEY_ENV_VAR = "FIRECRAWL_API_KEY";
const FIRECRAWL_URL_ENV_VAR = "FIRECRAWL_API_URL";
export const FIRECRAWL_PROVIDER_META = {
  name: "firecrawl",
  label: "Firecrawl",
  capabilities: { search: true, fetch: true },
  connection: {
    // The cloud API needs a key on every call; a self-hosted instance ignores
    // the token it is sent, so a key is still declared as required.
    apiKey: { required: true, env: [FIRECRAWL_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [FIRECRAWL_URL_ENV_VAR], default: FIRECRAWL_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new FirecrawlProvider({
      apiKey: creds.apiKey ?? "",
      baseUrl: creds.baseUrl ?? "",
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
} as const;

interface FirecrawlSearchResult {
  title?: string;
  url?: string;
  description?: string;
}

interface FirecrawlSearchResponse {
  success?: boolean;
  data?: { web?: FirecrawlSearchResult[] };
  error?: string;
}

interface FirecrawlScrapeResponse {
  success?: boolean;
  data?: {
    markdown?: string;
    rawHtml?: string;
    metadata?: {
      title?: string;
      description?: string;
      language?: string;
      statusCode?: number;
    };
  };
  error?: string;
}

/**
 * Whether this call asks Firecrawl for the page's own HTML. Firecrawl has no
 * unprocessed-body mode, so `raw` gets the raw HTML — the least processed thing
 * it returns — and every other format gets its Markdown.
 *
 * @param format - How the caller wants the body represented.
 * @returns The scrape format, and the response field that carries it.
 */
function scrapeWantsHtml(format: FetchFormat): boolean {
  return format === "raw";
}

function normalizeFirecrawlResults(results: FirecrawlSearchResult[]): SearchResult[] {
  return toSearchResults(results, (r) => ({
    title: r.title,
    url: r.url,
    snippet: r.description,
  }));
}

export interface FirecrawlOptions {
  apiKey: string;
  baseUrl: string;
  headers?: Readonly<Record<string, string>>;
  proxy?: ProxySetting;
}

export class FirecrawlProvider implements FullProvider {
  readonly name = FIRECRAWL_PROVIDER_META.name;
  readonly label = FIRECRAWL_PROVIDER_META.label;

  private readonly request;
  private readonly baseUrl: string;

  constructor(private readonly options: FirecrawlOptions) {
    this.request = createVendorRequest(options.headers, options.proxy);
    this.baseUrl = stripTrailingSlashes(options.baseUrl.trim());
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${this.baseUrl}/v2/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.options.apiKey}`,
      },
      body: JSON.stringify({
        query,
        limit: maxResults,
      }),
      signal,
    });

    const raw = await readApiJson<FirecrawlSearchResponse>(res, this.label, "Search");
    return { results: normalizeFirecrawlResults(raw.data?.web ?? []) };
  }

  async fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    const wantsHtml = scrapeWantsHtml(format);
    const res = await this.request(`${this.baseUrl}/v2/scrape`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.options.apiKey}`,
      },
      body: JSON.stringify({
        url,
        formats: [{ type: wantsHtml ? "rawHtml" : "markdown" }],
      }),
      signal,
    });

    const raw = await readApiJson<FirecrawlScrapeResponse>(res, this.label, "Fetch");

    if (!raw.success) {
      throw new Error(`${this.label} Fetch API error: ${raw.error ?? "scrape failed"}`);
    }

    const content = wantsHtml ? raw.data?.rawHtml : raw.data?.markdown;
    if (!content) {
      throw emptyContentError(this.label, url);
    }

    return {
      text: content,
      title: raw.data?.metadata?.title || undefined,
      contentType: wantsHtml ? "text/html" : "text/markdown",
    };
  }
}
