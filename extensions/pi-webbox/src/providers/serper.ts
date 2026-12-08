import type {
  ProviderCredentials,
  SearchContext,
  SearchProvider,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { createVendorRequest, readApiJson } from "#src/support/http.ts";

const SERPER_API_URL = "https://google.serper.dev/search";
const SERPER_API_KEY_ENV_VAR = "SERPER_API_KEY";
export const SERPER_PROVIDER_META = {
  name: "serper",
  label: "Serper",
  capabilities: { search: true, fetch: false },
  connection: { apiKey: { required: true, env: [SERPER_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials) =>
    new SerperProvider(creds.apiKey ?? "", creds.headers?.api),
} as const;

interface SerperOrganicResult {
  title?: string;
  link?: string;
  snippet?: string;
}

interface SerperRawResponse {
  organic?: SerperOrganicResult[];
  message?: string;
}

function normalizeSerperResults(results: SerperOrganicResult[]): SearchResult[] {
  return results.map((r) => ({
    title: r.title ?? "",
    url: r.link ?? "",
    snippet: r.snippet ?? "",
  }));
}

export class SerperProvider implements SearchProvider {
  readonly name = SERPER_PROVIDER_META.name;
  readonly label = SERPER_PROVIDER_META.label;

  private readonly request;

  constructor(
    private readonly apiKey: string,
    headers?: Readonly<Record<string, string>>,
  ) {
    this.request = createVendorRequest(headers);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(SERPER_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": this.apiKey,
      },
      body: JSON.stringify({
        q: query,
        num: maxResults,
      }),
      signal,
    });

    const raw = await readApiJson<SerperRawResponse>(res, this.label, "Search");
    return { results: normalizeSerperResults(raw.organic ?? []) };
  }
}
