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

const EXA_API_URL = "https://api.exa.ai/search";
const EXA_CONTENTS_API_URL = "https://api.exa.ai/contents";
const EXA_API_KEY_ENV_VAR = "EXA_API_KEY";
const EXA_RECENCY_MS: Record<NonNullable<SearchContext["recency"]>, number> = {
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
  year: 365 * 24 * 60 * 60 * 1000,
};

export const EXA_PROVIDER_META = {
  name: "exa",
  label: "Exa",
  capabilities: { search: true, fetch: true },
  searchFeatures: { recency: true, includeDomains: true, excludeDomains: true },
  connection: { apiKey: { required: true, env: [EXA_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new ExaProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
} as const;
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

function normalizeExaResults(results: ExaRawResult[]): SearchResult[] {
  return toSearchResults(results, (r) => ({ title: r.title, url: r.url, snippet: r.text }));
}

export class ExaProvider extends VendorBackedProvider implements FullProvider {
  readonly name = EXA_PROVIDER_META.name;
  readonly label = EXA_PROVIDER_META.label;

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal, recency, includeDomains, excludeDomains } = context;
    const startPublishedDate = recency
      ? new Date(Date.now() - EXA_RECENCY_MS[recency]).toISOString()
      : undefined;
    const res = await this.request(EXA_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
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

    const raw = await readApiJson<ExaRawResponse>(res, this.label, "Search");
    return { results: normalizeExaResults(raw.results ?? []) };
  }

  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    const res = await this.request(EXA_CONTENTS_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
      },
      body: JSON.stringify({
        ids: [url],
        text: { maxCharacters: EXA_MAX_FETCH_CHARACTERS },
      }),
      signal,
    });

    const data = await readApiJson<ExaRawResponse>(res, this.label, "Fetch");
    const result = data.results?.[0];

    if (!result?.text) {
      throw emptyContentError(this.label, url);
    }

    return {
      text: result.text,
      title: result.title || undefined,
      contentType: "text/plain",
    };
  }
}
