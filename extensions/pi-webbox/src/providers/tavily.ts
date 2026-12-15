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
import { toSearchResults, VendorBackedProvider } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";

const TAVILY_API_URL = "https://api.tavily.com/search";
const TAVILY_EXTRACT_API_URL = "https://api.tavily.com/extract";
const TAVILY_API_KEY_ENV_VAR = "TAVILY_API_KEY";
export const TAVILY_PROVIDER_META = {
  name: "tavily",
  label: "Tavily",
  capabilities: { search: true, fetch: true },
  searchFeatures: { recency: true, includeDomains: true, excludeDomains: true },
  connection: { apiKey: { required: true, env: [TAVILY_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new TavilyProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
} as const;

interface TavilyRawResult {
  title?: string;
  url?: string;
  content?: string;
}

interface TavilyRawResponse {
  results?: TavilyRawResult[];
  detail?: string;
  error?: string;
}

interface TavilyExtractResult {
  url?: string;
  raw_content?: string;
}

/** An extract request for one URL that Tavily could not read. */
interface TavilyFailedResult {
  url?: string;
  error?: string;
}

interface TavilyExtractResponse {
  results?: TavilyExtractResult[];
  failed_results?: TavilyFailedResult[];
}

function normalizeTavilyResults(results: TavilyRawResult[]): SearchResult[] {
  return toSearchResults(results, (r) => ({ title: r.title, url: r.url, snippet: r.content }));
}

export class TavilyProvider extends VendorBackedProvider implements FullProvider {
  readonly name = TAVILY_PROVIDER_META.name;
  readonly label = TAVILY_PROVIDER_META.label;

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal, recency, includeDomains, excludeDomains } = context;
    const res = await this.request(TAVILY_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: this.apiKey,
        query,
        max_results: maxResults,
        ...(recency ? { time_range: recency } : {}),
        ...(includeDomains?.length ? { include_domains: includeDomains } : {}),
        ...(excludeDomains?.length ? { exclude_domains: excludeDomains } : {}),
      }),
      signal,
    });

    const raw = await readApiJson<TavilyRawResponse>(res, this.label, "Search");
    return { results: normalizeTavilyResults(raw.results ?? []) };
  }

  async fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    // Tavily extracts either Markdown or plain text, never a page's own markup:
    // `raw` gets the plain text, the closest thing to an untouched body.
    const wantsMarkdown = format === "markdown";
    // Bearer header per current Tavily docs. search() above still sends
    // `api_key` in the body, the legacy form Tavily continues to accept.
    const res = await this.request(TAVILY_EXTRACT_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        urls: [url],
        format: wantsMarkdown ? "markdown" : "text",
      }),
      signal,
    });

    const data = await readApiJson<TavilyExtractResponse>(res, this.label, "Fetch");

    if (data.failed_results && data.failed_results.length > 0) {
      const failed = data.failed_results[0];
      throw new Error(
        `${this.label} Fetch API error: extraction failed for ${failed.url ?? url}: ${failed.error ?? "unknown error"}`,
      );
    }

    const result = data.results?.[0];
    if (!result?.raw_content) {
      throw emptyContentError(this.label, url);
    }

    return {
      text: result.raw_content,
      contentType: wantsMarkdown ? "text/markdown" : "text/plain",
    };
  }
}
