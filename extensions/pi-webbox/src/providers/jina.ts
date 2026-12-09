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
import { stripTrailingSlashes } from "#src/support/base-url.ts";
import {
  createVendorRequest,
  apiError,
  emptyContentError,
  readApiJson,
} from "#src/support/http.ts";
import { toSearchResults } from "#src/support/search-result.ts";

export const JINA_DEFAULT_SEARCH_URL = "https://s.jina.ai";
export const JINA_DEFAULT_READER_URL = "https://r.jina.ai";
const JINA_API_KEY_ENV_VAR = "JINA_API_KEY";
const JINA_SEARCH_URL_ENV_VAR = "JINA_SEARCH_URL";
const JINA_READER_URL_ENV_VAR = "JINA_READER_URL";
export const JINA_PROVIDER_META = {
  name: "jina",
  label: "Jina",
  capabilities: { search: true, fetch: true },
  connection: {
    apiKey: { required: true, env: [JINA_API_KEY_ENV_VAR] },
    // Searching and reading are separate services, so each takes its own URL:
    // this is the per-capability form. Both default to the vendor's hosts.
    baseUrl: {
      search: {
        required: true,
        env: [JINA_SEARCH_URL_ENV_VAR],
        default: JINA_DEFAULT_SEARCH_URL,
      },
      fetch: {
        required: true,
        env: [JINA_READER_URL_ENV_VAR],
        default: JINA_DEFAULT_READER_URL,
      },
    },
  },
  // Each half of Jina is a separate service, so the declaration is the
  // per-capability form: `creds.baseUrl` is the endpoint of the capability
  // being built — the search host for a search call, the reader for a fetch.
  create: (creds: ProviderCredentials) =>
    new JinaProvider({
      apiKey: creds.apiKey ?? "",
      baseUrl: creds.baseUrl ?? "",
      headers: creds.headers?.api,
    }),
} as const;

interface JinaSearchResult {
  title?: string;
  url?: string;
  description?: string;
}

interface JinaSearchResponse {
  code?: number;
  status?: number;
  data?:
    | JinaSearchResult[]
    | {
        query?: string;
        total?: number;
        results?: JinaSearchResult[];
      };
}

function normalizeJinaResults(results: JinaSearchResult[]): SearchResult[] {
  return toSearchResults(results, (r) => ({
    title: r.title,
    url: r.url,
    snippet: r.description,
  }));
}

/** What this provider was built with: the key, and this call's endpoint. */
interface JinaOptions {
  apiKey: string;
  baseUrl: string;
  headers?: Readonly<Record<string, string>>;
}

/**
 * Jina's two services are separate hosts, so one instance is built per call for
 * the capability being called: `baseUrl` is the search host for a `web_search`
 * call and the reader host for a `web_fetch` one. Each method talks to that one
 * host, which is why a single instance is never reused across the two tools.
 */
export class JinaProvider implements FullProvider {
  readonly name = JINA_PROVIDER_META.name;
  readonly label = JINA_PROVIDER_META.label;

  private readonly request;
  private readonly baseUrl: string;

  /** @param options - The resolved key, this call's endpoint and configured headers. */
  constructor(private readonly options: JinaOptions) {
    this.request = createVendorRequest(options.headers);
    this.baseUrl = stripTrailingSlashes(options.baseUrl);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    // Jina s.jina.ai uses the URL path for the query. The `num` query param
    // is not documented as supported — pass it for forward-compat, then
    // slice client-side so we always honor maxResults regardless of vendor
    // behavior.
    const url = new URL(`${this.baseUrl}/${encodeURIComponent(query)}`);
    url.searchParams.set("num", String(maxResults));

    const res = await this.request(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${this.options.apiKey}`,
      },
      signal,
    });

    const raw = await readApiJson<JinaSearchResponse>(res, this.label, "Search");
    const results = normalizeJinaResults(
      Array.isArray(raw.data) ? raw.data : (raw.data?.results ?? []),
    ).slice(0, maxResults);
    return { results };
  }

  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    // No Accept header = Reader returns markdown by default. Setting
    // Accept: text/plain would strip formatting and contradict the
    // contentType: "text/markdown" we report below.
    const res = await this.request(`${this.baseUrl}/${url}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
      },
      signal,
    });

    if (!res.ok) throw await apiError(this.label, "Fetch", res);

    const text = await res.text();
    if (!text.trim()) {
      throw emptyContentError(this.label, url);
    }
    return {
      text,
      contentType: "text/markdown",
    };
  }
}
