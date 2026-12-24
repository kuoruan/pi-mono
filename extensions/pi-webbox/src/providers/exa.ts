import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchFilters,
  SearchResponse,
} from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";

const EXA_API_URL = "https://api.exa.ai/search";
const EXA_CONTENTS_API_URL = "https://api.exa.ai/contents";
const EXA_API_KEY_ENV_VAR = "EXA_API_KEY";
const EXA_PROVIDER_NAME = "exa";
const EXA_PROVIDER_LABEL = "Exa";
const EXA_RECENCY_MS: Record<NonNullable<SearchFilters["recency"]>, number> = {
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
  year: 365 * 24 * 60 * 60 * 1000,
};

const EXA_MAX_SNIPPET_CHARACTERS = 300;

// Exa documents a 10 000-character maximum (its OpenAPI schema has
// `maximum: 10000`), but the live API accepts up to 1 000 000. Asking for the
// higher value lets pi-webbox's own truncation (DEFAULT_MAX_BYTES = 50 KiB) take
// over, which appends a truncation footer and spills the full content to a temp
// file the model can recover with the read tool.
const EXA_MAX_FETCH_CHARACTERS = 1_000_000;

interface ExaRawResult {
  title?: string;
  url?: string;
  text?: string;
}

interface ExaRawResponse {
  results?: ExaRawResult[];
  error?: string;
}

export const EXA_PROVIDER_META = {
  name: EXA_PROVIDER_NAME,
  label: EXA_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [EXA_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: {
      supportedKeys: ["recency", "includeDomains", "excludeDomains"],
    },
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains, excludeDomains } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const startPublishedDate = recency
        ? new Date(Date.now() - EXA_RECENCY_MS[recency]).toISOString()
        : undefined;
      const res = await request(EXA_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          query,
          numResults: maxResults,
          contents: {
            text: { maxCharacters: EXA_MAX_SNIPPET_CHARACTERS },
          },
          ...(startPublishedDate ? { startPublishedDate } : {}),
          ...(includeDomains?.length ? { includeDomains } : {}),
          ...(excludeDomains?.length ? { excludeDomains } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<ExaRawResponse>(
        res,
        EXA_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      return {
        results: toSearchResults(raw.results, (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.text,
        })),
      };
    },
  },
  fetch: {
    async run(
      url: string,
      _format: FetchFormat,
      context: FetchCallContext,
    ): Promise<FetchResponse> {
      const { signal } = context;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(EXA_CONTENTS_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          ids: [url],
          text: { maxCharacters: EXA_MAX_FETCH_CHARACTERS },
        }),
        signal,
      });

      const data = await readApiJson<ExaRawResponse>(
        res,
        EXA_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      const result = data.results?.[0];

      if (!result?.text) {
        throw emptyContentError(EXA_PROVIDER_LABEL, url);
      }

      return {
        text: result.text,
        title: result.title || undefined,
        contentType: "text/plain",
      };
    },
  },
} as const satisfies ProviderDefinition;
