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

// The platform is served from two regional hosts with identical endpoint
// paths: `.ai` is the default, `.cn` serves the mainland.
export const KIMI_DEFAULT_URL = "https://api.moonshot.ai";
const KIMI_API_KEY_ENV_VAR = "MOONSHOT_API_KEY";
const KIMI_URL_ENV_VAR = "KIMI_BASE_URL";
// `limit` is 1–20 on this API; the tool's default (5) is already inside it.
const KIMI_MAX_RESULTS = 20;

export const KIMI_PROVIDER_META: ProviderMeta = {
  name: "kimi",
  label: "Kimi",
  capabilities: { search: true, fetch: true },
  connection: {
    apiKey: { required: true, env: [KIMI_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [KIMI_URL_ENV_VAR], default: KIMI_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new KimiProvider({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

interface KimiRow {
  title?: string;
  url?: string;
  snippet?: string;
  text?: string;
}

interface KimiSearchResponse {
  search_results?: KimiRow[];
}

interface KimiFetchResponse {
  markdown?: string;
  title?: string;
}

/**
 * Maps the vendor's rows onto the tool's shape.
 *
 * @param rows - The rows the vendor returned.
 * @returns One result per row, in order.
 */
function normalizeKimiResults(rows: KimiRow[]): SearchResult[] {
  // `text` is the page body, sent only when the request asked for it; the
  // summary is what a result carries otherwise.
  return toSearchResults(rows, (row) => ({
    title: row.title,
    url: row.url,
    snippet: row.snippet || row.text,
  }));
}

/** Kimi's Basic Search and URL Fetch: two plain JSON endpoints. */
export class KimiProvider extends BaseUrlProvider implements FullProvider {
  readonly name = KIMI_PROVIDER_META.name;
  readonly label = KIMI_PROVIDER_META.label;

  /**
   * @param query - The search query.
   * @param context - The requested result count and cancellation.
   * @returns The results the tool reports.
   */
  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${this.baseUrl}/v1/tools/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      // The field is `text_query`, not `query`.
      body: JSON.stringify({ text_query: query, limit: Math.min(maxResults, KIMI_MAX_RESULTS) }),
      signal,
    });

    const raw = await readApiJson<KimiSearchResponse>(res, this.label, "Search");
    return { results: normalizeKimiResults(raw.search_results ?? []) };
  }

  /**
   * The Fetch API answers with the page's Markdown, so every format reports the
   * same media type.
   *
   * @param url - The page to fetch.
   * @param _format - Ignored: the API returns Markdown whatever was asked for.
   * @param context - The call's cancellation signal.
   * @returns The page body and its title.
   */
  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const res = await this.request(`${this.baseUrl}/v1/tools/fetch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ url }),
      signal: context.signal,
    });

    const raw = await readApiJson<KimiFetchResponse>(res, this.label, "Fetch");
    if (!raw.markdown) throw emptyContentError(this.label, url);
    return {
      text: raw.markdown,
      ...(raw.title ? { title: raw.title } : {}),
      contentType: "text/markdown",
    };
  }
}
