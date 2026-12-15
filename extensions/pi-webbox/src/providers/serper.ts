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

const SERPER_API_URL = "https://google.serper.dev/search";
/** The scrape API answers at its host root — there is no path after it. */
const SERPER_SCRAPE_URL = "https://scrape.serper.dev";
const SERPER_API_KEY_ENV_VAR = "SERPER_API_KEY";
const SERPER_TIME_RANGE: Record<NonNullable<SearchContext["recency"]>, string> = {
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};

export const SERPER_PROVIDER_META = {
  name: "serper",
  label: "Serper",
  capabilities: { search: true, fetch: true },
  searchFeatures: { recency: true },
  connection: { apiKey: { required: true, env: [SERPER_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new SerperProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
} as const;

interface SerperOrganicResult {
  title?: string;
  link?: string;
  snippet?: string;
}

interface SerperRawResponse {
  organic?: SerperOrganicResult[];
  message?: string;
}

interface SerperScrapeResponse {
  text?: string;
  markdown?: string;
  metadata?: { title?: string };
}

/** What one `fetch` format asks Serper for, and where the answer lands. */
interface ScrapeFormat {
  /** Whether the request turns the Markdown rendering on. */
  wantsMarkdown: boolean;
  /** The response field the content comes back in. */
  field: "text" | "markdown";
  contentType: string;
}

/**
 * Serper has no unprocessed-body mode: the scrape API always returns the page's
 * text and renders Markdown on request. So `raw` gets the text, the least
 * processed thing it returns, and the other formats get what they asked for.
 */
const SCRAPE_FORMATS: Record<FetchFormat, ScrapeFormat> = {
  text: { wantsMarkdown: false, field: "text", contentType: "text/plain" },
  markdown: { wantsMarkdown: true, field: "markdown", contentType: "text/markdown" },
  raw: { wantsMarkdown: false, field: "text", contentType: "text/plain" },
};

function normalizeSerperResults(results: SerperOrganicResult[]): SearchResult[] {
  return toSearchResults(results, (r) => ({ title: r.title, url: r.link, snippet: r.snippet }));
}

export class SerperProvider extends VendorBackedProvider implements FullProvider {
  readonly name = SERPER_PROVIDER_META.name;
  readonly label = SERPER_PROVIDER_META.label;

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal, recency } = context;
    const res = await this.request(SERPER_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": this.apiKey,
      },
      body: JSON.stringify({
        q: query,
        num: maxResults,
        ...(recency ? { tbs: SERPER_TIME_RANGE[recency] } : {}),
      }),
      signal,
    });

    const raw = await readApiJson<SerperRawResponse>(res, this.label, "Search");
    return { results: normalizeSerperResults(raw.organic ?? []) };
  }

  async fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const wants = SCRAPE_FORMATS[format];
    const res = await this.request(SERPER_SCRAPE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": this.apiKey,
      },
      body: JSON.stringify({
        url,
        includeMarkdown: wants.wantsMarkdown || undefined,
      }),
      signal: context.signal,
    });

    const raw = await readApiJson<SerperScrapeResponse>(res, this.label, "Fetch");
    const content = raw[wants.field];
    if (!content) throw emptyContentError(this.label, url);

    return {
      text: content,
      title: raw.metadata?.title || undefined,
      contentType: wants.contentType,
    };
  }
}
