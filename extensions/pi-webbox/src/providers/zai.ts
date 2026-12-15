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
import { BaseUrlProvider, toSearchResults } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";

// The platform is served from regional hosts with the same paths: `api.z.ai` is
// the default, `open.bigmodel.cn` serves the mainland.
export const ZAI_DEFAULT_URL = "https://api.z.ai";
const ZAI_API_PATH = "/api/paas/v4";
// The key is the platform's own: its official SDK reads it from this name.
const ZAI_API_KEY_ENV_VAR = "ZAI_API_KEY";
const ZAI_URL_ENV_VAR = "ZAI_BASE_URL";
// `count` is 1–50; a larger value is refused rather than clamped.
const ZAI_MAX_RESULTS = 50;

export const ZAI_PROVIDER_META: ProviderMeta = {
  name: "zai",
  label: "Z.AI",
  capabilities: { search: true, fetch: true },
  connection: {
    apiKey: { required: true, env: [ZAI_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [ZAI_URL_ENV_VAR], default: ZAI_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new ZaiProvider({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

interface ZaiRow {
  title?: string;
  link?: string;
  content?: string;
}

interface ZaiSearchResponse {
  search_result?: ZaiRow[];
}

interface ZaiReaderResponse {
  reader_result?: {
    title?: string;
    content?: string;
  };
}

/**
 * Maps the vendor's rows onto the tool's shape.
 *
 * @param rows - The rows the vendor returned.
 * @returns One result per row, in order.
 */
function normalizeZaiResults(rows: ZaiRow[]): SearchResult[] {
  return toSearchResults(rows, (row) => ({
    title: row.title,
    url: row.link,
    snippet: row.content,
  }));
}

/**
 * Z.AI's Web Search for results and its Web Reader for one page's body. Each
 * are plain JSON endpoints on the same host and key.
 */
export class ZaiProvider extends BaseUrlProvider implements FullProvider {
  readonly name = ZAI_PROVIDER_META.name;
  readonly label = ZAI_PROVIDER_META.label;

  /**
   * @param query - The search query.
   * @param context - The requested result count and cancellation.
   * @returns The results the tool reports.
   */
  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${this.baseUrl}${ZAI_API_PATH}/web_search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      // `search_engine` is left to the platform: it has several engines, and
      // which one answers is the vendor's choice, not the caller's.
      body: JSON.stringify({
        search_query: query,
        count: Math.min(maxResults, ZAI_MAX_RESULTS),
      }),
      signal,
    });

    const raw = await readApiJson<ZaiSearchResponse>(res, this.label, "Search");
    return { results: normalizeZaiResults(raw.search_result ?? []) };
  }

  /**
   * The Reader answers with the page's Markdown, so every format reports the
   * same media type.
   *
   * @param url - The page to read.
   * @param _format - Ignored: the Reader returns Markdown.
   * @param context - The call's cancellation signal.
   * @returns The page body and its title.
   */
  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const res = await this.request(`${this.baseUrl}${ZAI_API_PATH}/reader`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ url, return_format: "markdown" }),
      signal: context.signal,
    });

    const raw = await readApiJson<ZaiReaderResponse>(res, this.label, "Fetch");
    const page = raw.reader_result;
    if (!page?.content) throw emptyContentError(this.label, url);
    return {
      text: page.content,
      ...(page.title ? { title: page.title } : {}),
      contentType: "text/markdown",
    };
  }
}
