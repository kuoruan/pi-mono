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
import { BaseUrlProvider, toSearchResults } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";

export const FIRECRAWL_DEFAULT_URL = "https://api.firecrawl.dev";
const FIRECRAWL_API_KEY_ENV_VAR = "FIRECRAWL_API_KEY";
const FIRECRAWL_URL_ENV_VAR = "FIRECRAWL_API_URL";
const FIRECRAWL_TIME_RANGE: Record<NonNullable<SearchContext["recency"]>, string> = {
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};

export const FIRECRAWL_PROVIDER_META = {
  name: "firecrawl",
  label: "Firecrawl",
  capabilities: { search: true, fetch: true },
  searchFeatures: { recency: true, includeDomains: true, excludeDomains: true },
  connection: {
    // The cloud API needs a key on every call; a self-hosted instance ignores
    // the token it is sent, so a key is still declared as required.
    apiKey: { required: true, env: [FIRECRAWL_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [FIRECRAWL_URL_ENV_VAR], default: FIRECRAWL_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new FirecrawlProvider({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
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
 * @returns True when the call asks for the page's own HTML.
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

export class FirecrawlProvider extends BaseUrlProvider implements FullProvider {
  readonly name = FIRECRAWL_PROVIDER_META.name;
  readonly label = FIRECRAWL_PROVIDER_META.label;

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal, recency, includeDomains, excludeDomains } = context;
    const res = await this.request(`${this.baseUrl}/v2/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        query,
        limit: maxResults,
        ...(recency ? { tbs: FIRECRAWL_TIME_RANGE[recency] } : {}),
        ...(includeDomains?.length ? { includeDomains } : {}),
        ...(excludeDomains?.length ? { excludeDomains } : {}),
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
        Authorization: `Bearer ${this.apiKey}`,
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
