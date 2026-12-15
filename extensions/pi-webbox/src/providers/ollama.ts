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
import {
  BaseUrlProvider,
  type BaseUrlProviderOptions,
  toSearchResults,
} from "#src/providers/vendor.ts";
import { capErrorBody, emptyContentError, parseJsonBody } from "#src/support/http.ts";
import { isLoopbackUrl } from "#src/support/url.ts";

export const OLLAMA_DEFAULT_URL = "http://localhost:11434";
const OLLAMA_API_KEY_ENV_VAR = "OLLAMA_API_KEY";
const OLLAMA_HOST_ENV_VAR = "OLLAMA_HOST";

// Ollama API paths. Cloud (ollama.com) serves stable /api/... paths; local
// instances use /api/experimental/... (at least through v0.24).
const CLOUD_SEARCH_PATH = "/api/web_search";
const CLOUD_FETCH_PATH = "/api/web_fetch";
const LOCAL_SEARCH_PATH = "/api/experimental/web_search";
const LOCAL_FETCH_PATH = "/api/experimental/web_fetch";

// A reachable Ollama can still refuse the call; the hint names the fix. Statuses
// with nothing specific to say get no hint.
const STATUS_HINTS: Partial<Record<number, string>> = {
  401: " (run `ollama signin` to authenticate)",
  404: " (the Ollama instance may not support this web endpoint; ensure you are running a recent version)",
};

export const OLLAMA_PROVIDER_META: ProviderMeta = {
  name: "ollama",
  label: "Ollama",
  capabilities: { search: true, fetch: true },
  connection: {
    apiKey: { required: false, env: [OLLAMA_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [OLLAMA_HOST_ENV_VAR], default: OLLAMA_DEFAULT_URL },
  },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new OllamaProvider({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

// What a failed `fetch` carries: Node hangs the syscall error here, and its
// `code` is the one field worth reading.
interface SyscallError {
  code?: string;
}

interface ErrorWithCause {
  cause?: SyscallError;
}

interface OllamaRawSearchResult {
  title?: string;
  url?: string;
  content?: string;
}

interface OllamaSearchResponse {
  results?: OllamaRawSearchResult[];
}

interface OllamaFetchResponse {
  title?: string;
  content?: string;
  links?: string[];
}

function normalizeOllamaResults(raw: OllamaSearchResponse): SearchResult[] {
  return toSearchResults(raw.results ?? [], (r) => ({
    title: r.title,
    url: r.url,
    snippet: r.content,
  }));
}
/**
 * Whether a request failure is "nothing is listening there".
 *
 * @param error - The caught value.
 * @returns Whether the cause carries `ECONNREFUSED`.
 */
function isConnectionRefused(error: unknown): boolean {
  if (error instanceof TypeError) {
    const cause = (error as unknown as ErrorWithCause).cause;
    return cause?.code === "ECONNREFUSED";
  }
  return false;
}

/**
 * The actionable form of a connection failure.
 *
 * @param host - The base URL that refused the connection.
 * @returns The error the tool surfaces.
 */
function connectionRefusedError(host: string): Error {
  return new Error(
    `Could not connect to Ollama at ${host}. Make sure Ollama is running (ollama serve).`,
  );
}

export class OllamaProvider extends BaseUrlProvider implements FullProvider {
  readonly name = OLLAMA_PROVIDER_META.name;
  readonly label = OLLAMA_PROVIDER_META.label;
  private readonly local: boolean;

  /** @param options - The resolved endpoint, key and configured headers. */
  constructor(options: BaseUrlProviderOptions) {
    super(options);
    this.local = isLoopbackUrl(this.baseUrl);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    return this.withConnectionHint(async () => {
      const path = this.local ? LOCAL_SEARCH_PATH : CLOUD_SEARCH_PATH;
      const res = await this.request(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify({ query, max_results: maxResults }),
        signal,
      });
      if (!res.ok) throw await this.formatError("Search", res);
      const raw = await parseJsonBody<OllamaSearchResponse>(res, this.label, "Search");
      return { results: normalizeOllamaResults(raw) };
    });
  }

  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    return this.withConnectionHint(async () => {
      const path = this.local ? LOCAL_FETCH_PATH : CLOUD_FETCH_PATH;
      const res = await this.request(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify({ url }),
        signal,
      });
      if (!res.ok) throw await this.formatError("Fetch", res);
      const data = await parseJsonBody<OllamaFetchResponse>(res, this.label, "Fetch");
      if (!data.content) {
        throw emptyContentError(this.label, url);
      }
      return {
        text: data.content,
        title: data.title || undefined,
        contentType: "text/plain",
      };
    });
  }

  // Rewrites the one connection failure worth explaining — a local Ollama that
  // is not running answers ECONNREFUSED, which Node reports as a bare
  // `TypeError: fetch failed`. Every other error passes through untouched.
  private async withConnectionHint<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (isConnectionRefused(error)) throw connectionRefusedError(this.baseUrl);
      throw error;
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  private async formatError(label: string, res: Response): Promise<Error> {
    const body = await res.text();
    return new Error(
      `${this.label} ${label} API error (${res.status})${STATUS_HINTS[res.status] ?? ""}: ${capErrorBody(body)}`,
    );
  }
}
