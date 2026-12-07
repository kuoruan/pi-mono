import type {
  FetchContext,
  FetchResponse,
  FullProvider,
  ProviderCredentials,
  SearchContext,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";

const FIRECRAWL_API_URL = "https://api.firecrawl.dev/v1";
const FIRECRAWL_API_KEY_ENV_VAR = "FIRECRAWL_API_KEY";
export const FIRECRAWL_PROVIDER_META = {
  name: "firecrawl",
  label: "Firecrawl",
  capabilities: { search: true, fetch: true },
  connection: { apiKey: { required: true, env: [FIRECRAWL_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials) => new FirecrawlProvider(creds.apiKey ?? ""),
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
    html?: string;
    metadata?: {
      title?: string;
      description?: string;
      language?: string;
      statusCode?: number;
    };
  };
  error?: string;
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

  constructor(private readonly apiKey: string) {}

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await fetch(`${FIRECRAWL_API_URL}/search`, {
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

  async fetch(url: string, _raw: boolean, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    const res = await fetch(`${FIRECRAWL_API_URL}/scrape`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        url,
        formats: ["markdown"],
      }),
      signal,
    });

    const raw = await readApiJson<FirecrawlScrapeResponse>(res, this.label, "Fetch");

    if (!raw.success) {
      throw new Error(`${this.label} Fetch API error: ${raw.error ?? "scrape failed"}`);
    }

    if (!raw.data?.markdown) {
      throw emptyContentError(this.label, url);
    }

    return {
      text: raw.data.markdown,
      title: raw.data.metadata?.title || undefined,
      contentType: "text/markdown",
    };
  }
}
