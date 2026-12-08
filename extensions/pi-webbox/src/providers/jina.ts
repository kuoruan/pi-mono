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
import {
  createVendorRequest,
  apiError,
  emptyContentError,
  readApiJson,
} from "#src/support/http.ts";

const JINA_SEARCH_API_URL = "https://s.jina.ai/";
const JINA_READER_API_URL = "https://r.jina.ai/";
const JINA_API_KEY_ENV_VAR = "JINA_API_KEY";
export const JINA_PROVIDER_META = {
  name: "jina",
  label: "Jina",
  capabilities: { search: true, fetch: true },
  connection: { apiKey: { required: true, env: [JINA_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials) => new JinaProvider(creds.apiKey ?? "", creds.headers?.api),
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
  return results.map((r) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    snippet: r.description ?? "",
  }));
}

export class JinaProvider implements FullProvider {
  readonly name = JINA_PROVIDER_META.name;
  readonly label = JINA_PROVIDER_META.label;

  private readonly request;

  constructor(
    private readonly apiKey: string,
    headers?: Readonly<Record<string, string>>,
  ) {
    this.request = createVendorRequest(headers);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    // Jina s.jina.ai uses the URL path for the query. The `num` query param
    // is not documented as supported — pass it for forward-compat, then
    // slice client-side so we always honor maxResults regardless of vendor
    // behavior.
    const url = new URL(`${JINA_SEARCH_API_URL}${encodeURIComponent(query)}`);
    url.searchParams.set("num", String(maxResults));

    const res = await this.request(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${this.apiKey}`,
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
    const res = await this.request(`${JINA_READER_API_URL}${url}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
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
