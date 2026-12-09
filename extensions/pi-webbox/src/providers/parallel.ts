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
import { createVendorRequest, emptyContentError, readApiJson } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { toSearchResults } from "#src/support/search-result.ts";

const PARALLEL_API_URL = "https://api.parallel.ai";
const PARALLEL_API_KEY_ENV_VAR = "PARALLEL_API_KEY";

export const PARALLEL_PROVIDER_META: ProviderMeta = {
  name: "parallel",
  label: "Parallel",
  capabilities: { search: true, fetch: true },
  connection: { apiKey: { required: true, env: [PARALLEL_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new ParallelProvider(creds.apiKey ?? "", creds.headers?.api, runtime?.proxy),
};

interface ParallelResult {
  url?: string;
  title?: string | null;
  excerpts?: string[];
  full_content?: string;
}

interface ParallelSearchResponse {
  results?: ParallelResult[];
}

interface ParallelExtractResponse {
  results?: ParallelResult[];
  errors?: { url?: string; error_type?: string; content?: string }[];
}

/**
 * Maps Parallel's rows onto the tool's shape. Each row carries a list of
 * excerpts rather than one snippet, so they are joined in reading order.
 *
 * @param rows - The response's `results`.
 * @returns The results the tool reports.
 */
function normalizeParallelResults(rows: ParallelResult[]): SearchResult[] {
  return toSearchResults(rows, (row) => ({
    title: row.title,
    url: row.url,
    snippet: (row.excerpts ?? []).join(" ").trim(),
  }));
}

export class ParallelProvider implements FullProvider {
  readonly name = PARALLEL_PROVIDER_META.name;
  readonly label = PARALLEL_PROVIDER_META.label;

  private readonly request;

  constructor(
    private readonly apiKey: string,
    headers?: Readonly<Record<string, string>>,
    proxy?: ProxySetting,
  ) {
    this.request = createVendorRequest(headers, proxy);
  }

  /**
   * The headers every request carries: JSON and the key. Parallel reads its key
   * from `x-api-key` rather than the Authorization header.
   *
   * @returns A fresh header map for one request.
   */
  private headers(): Record<string, string> {
    return { "Content-Type": "application/json", "x-api-key": this.apiKey };
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${PARALLEL_API_URL}/v1/search`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        search_queries: [query],
        // These are the only fields the API accepts at this level; every knob
        // about how many results come back lives under `advanced_settings`.
        advanced_settings: { max_results: maxResults },
      }),
      signal,
    });

    const raw = await readApiJson<ParallelSearchResponse>(res, this.label, "Search");
    return { results: normalizeParallelResults(raw.results ?? []) };
  }

  /**
   * Parallel returns Markdown for extracted pages and has no unprocessed-body
   * mode, so every format reports the same media type.
   *
   * @param url - The page to extract.
   * @param _format - Ignored: Parallel returns Markdown whatever was asked for.
   * @param context - The call's cancellation signal.
   * @returns The extracted Markdown.
   */
  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const res = await this.request(`${PARALLEL_API_URL}/v1/extract`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        urls: [url],
        advanced_settings: { full_content: true },
      }),
      signal: context.signal,
    });

    const raw = await readApiJson<ParallelExtractResponse>(res, this.label, "Fetch");
    const page = raw.results?.[0];
    const content = page?.full_content;
    if (!content) {
      // A page that could not be read arrives in `errors` beside a 200.
      const failure = raw.errors?.[0];
      if (failure) {
        throw new Error(
          `${this.label} Fetch API error: ${failure.content ?? failure.error_type ?? "extract failed"}`,
        );
      }
      throw emptyContentError(this.label, url);
    }

    return { text: content, title: page?.title || undefined, contentType: "text/markdown" };
  }
}
