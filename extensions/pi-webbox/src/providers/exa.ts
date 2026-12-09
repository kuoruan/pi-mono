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
import { createVendorRequest, emptyContentError, readApiJson } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { toSearchResults } from "#src/support/search-result.ts";

const EXA_API_URL = "https://api.exa.ai/search";
const EXA_CONTENTS_API_URL = "https://api.exa.ai/contents";
const EXA_API_KEY_ENV_VAR = "EXA_API_KEY";
export const EXA_PROVIDER_META = {
  name: "exa",
  label: "Exa",
  capabilities: { search: true, fetch: true },
  connection: { apiKey: { required: true, env: [EXA_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new ExaProvider(creds.apiKey ?? "", creds.headers?.api, runtime?.proxy),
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

export class ExaProvider implements FullProvider {
  readonly name = EXA_PROVIDER_META.name;
  readonly label = EXA_PROVIDER_META.label;

  private readonly request;

  constructor(
    private readonly apiKey: string,
    headers?: Readonly<Record<string, string>>,
    proxy?: ProxySetting,
  ) {
    this.request = createVendorRequest(headers, proxy);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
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
