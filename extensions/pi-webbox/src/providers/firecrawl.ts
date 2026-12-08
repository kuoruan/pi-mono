import type {
  FetchContext,
  FetchFormat,
  FetchResponse,
  FullProvider,
  ProviderCredentials,
  SearchContext,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { createVendorRequest, emptyContentError, readApiJson } from "#src/support/http.ts";

const FIRECRAWL_API_URL = "https://api.firecrawl.dev/v1";
const FIRECRAWL_API_KEY_ENV_VAR = "FIRECRAWL_API_KEY";
export const FIRECRAWL_PROVIDER_META = {
  name: "firecrawl",
  label: "Firecrawl",
  capabilities: { search: true, fetch: true },
  connection: { apiKey: { required: true, env: [FIRECRAWL_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials) =>
    new FirecrawlProvider(creds.apiKey ?? "", creds.headers?.api),
} as const;

interface FirecrawlSearchResult {
  title?: string;
  url?: string;
  description?: string;
}

interface FirecrawlSearchResponse {
  success?: boolean;
  data?: FirecrawlSearchResult[];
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
 * The scrape format this call asks for. Firecrawl has no unprocessed-body mode,
 * so `raw` gets the page's own HTML — the least processed thing it returns — and
 * every other format gets its Markdown.
 *
 * @param format - How the caller wants the body represented.
 * @returns The scrape format, and the response field that carries it.
 */
function scrapeWantsHtml(format: FetchFormat): boolean {
  return format === "raw";
}

function normalizeFirecrawlResults(results: FirecrawlSearchResult[]): SearchResult[] {
  return results.map((r) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    snippet: r.description ?? "",
  }));
}

export class FirecrawlProvider implements FullProvider {
  readonly name = FIRECRAWL_PROVIDER_META.name;
  readonly label = FIRECRAWL_PROVIDER_META.label;

  private readonly request;

  constructor(
    private readonly apiKey: string,
    headers?: Readonly<Record<string, string>>,
  ) {
    this.request = createVendorRequest(headers);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${FIRECRAWL_API_URL}/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        query,
        limit: maxResults,
      }),
      signal,
    });

    const raw = await readApiJson<FirecrawlSearchResponse>(res, this.label, "Search");
    return { results: normalizeFirecrawlResults(raw.data ?? []) };
  }

  async fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    const wantsHtml = scrapeWantsHtml(format);
    const res = await this.request(`${FIRECRAWL_API_URL}/scrape`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        url,
        formats: [wantsHtml ? "rawHtml" : "markdown"],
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
