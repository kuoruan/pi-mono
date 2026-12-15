import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchResponse,
} from "#src/catalog/types.ts";
import {
  providerApiKey,
  providerBaseUrl,
  providerRequest,
  toSearchResults,
} from "#src/providers/vendor.ts";
import { classifyHttpStatus, FetchError } from "#src/support/errors.ts";
import {
  capErrorBody,
  emptyContentError,
  parseJsonBody,
  readErrorText,
} from "#src/support/http.ts";
import { isLoopbackUrl } from "#src/support/url.ts";
import { isRecord } from "#src/support/values.ts";

export const OLLAMA_DEFAULT_URL = "http://localhost:11434";
const OLLAMA_API_KEY_ENV_VAR = "OLLAMA_API_KEY";
const OLLAMA_HOST_ENV_VAR = "OLLAMA_HOST";
const OLLAMA_PROVIDER_NAME = "ollama";
const OLLAMA_PROVIDER_LABEL = "Ollama";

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

/**
 * Whether a request failure is "nothing is listening there".
 *
 * @param error - The caught value.
 * @returns Whether the cause carries `ECONNREFUSED`.
 */
function isConnectionRefused(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  const cause = error.cause;
  return isRecord(cause) && cause.code === "ECONNREFUSED";
}

/**
 * The actionable form of a connection failure.
 *
 * @param host - The base URL that refused the connection.
 * @param cause - The original connection failure.
 * @returns The error the tool surfaces.
 */
function connectionRefusedError(host: string, cause: unknown): Error {
  return new FetchError(
    "retryable-network",
    `Could not connect to Ollama at ${host}. Make sure Ollama is running (ollama serve).`,
    { cause },
  );
}

function ollamaHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

async function formatError(kind: string, res: Response): Promise<Error> {
  const body = await readErrorText(res);
  return new FetchError(
    classifyHttpStatus(res.status),
    `${OLLAMA_PROVIDER_LABEL} ${kind} API error (${res.status})${STATUS_HINTS[res.status] ?? ""}: ${capErrorBody(body)}`,
    { status: res.status },
  );
}

// Rewrites the one connection failure worth explaining — a local Ollama that
// is not running answers ECONNREFUSED, which Node reports as a bare
// `TypeError: fetch failed`. Every other error passes through untouched.
async function withConnectionHint<T>(baseUrl: string, request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (isConnectionRefused(error)) throw connectionRefusedError(baseUrl, error);
    throw error;
  }
}

export const OLLAMA_PROVIDER_META = {
  name: OLLAMA_PROVIDER_NAME,
  label: OLLAMA_PROVIDER_LABEL,
  connection: {
    apiKey: { required: false, env: [OLLAMA_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [OLLAMA_HOST_ENV_VAR], default: OLLAMA_DEFAULT_URL },
  },
  headers: { api: true },
  search: {
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const local = isLoopbackUrl(baseUrl);
      return withConnectionHint(baseUrl, async () => {
        const path = local ? LOCAL_SEARCH_PATH : CLOUD_SEARCH_PATH;
        const res = await request(`${baseUrl}${path}`, {
          method: "POST",
          headers: ollamaHeaders(apiKey),
          body: JSON.stringify({ query, max_results: maxResults }),
          signal,
        });
        if (!res.ok) throw await formatError("Search", res);
        const raw = await parseJsonBody<OllamaSearchResponse>(res, OLLAMA_PROVIDER_LABEL, "Search");
        return {
          results: toSearchResults(raw.results ?? [], (r) => ({
            title: r.title,
            url: r.url,
            snippet: r.content,
          })),
        };
      });
    },
  },
  fetch: {
    async run(
      url: string,
      _format: FetchFormat,
      context: FetchCallContext,
    ): Promise<FetchResponse> {
      const { signal } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const local = isLoopbackUrl(baseUrl);
      return withConnectionHint(baseUrl, async () => {
        const path = local ? LOCAL_FETCH_PATH : CLOUD_FETCH_PATH;
        const res = await request(`${baseUrl}${path}`, {
          method: "POST",
          headers: ollamaHeaders(apiKey),
          body: JSON.stringify({ url }),
          signal,
        });
        if (!res.ok) throw await formatError("Fetch", res);
        const data = await parseJsonBody<OllamaFetchResponse>(res, OLLAMA_PROVIDER_LABEL, "Fetch");
        if (!data.content) {
          throw emptyContentError(OLLAMA_PROVIDER_LABEL, url);
        }
        return {
          text: data.content,
          title: data.title || undefined,
          contentType: "text/plain",
        };
      });
    },
  },
} as const satisfies ProviderDefinition;
