import type {
  ProviderCredentials,
  ProviderRuntime,
  SearchContext,
  SearchProvider,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { createVendorRequest, readApiJson } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { toSearchResults } from "#src/support/search-result.ts";

const PERPLEXITY_API_URL = "https://api.perplexity.ai/search";
const PERPLEXITY_API_KEY_ENV_VAR = "PERPLEXITY_API_KEY";
export const PERPLEXITY_PROVIDER_META = {
  name: "perplexity",
  label: "Perplexity",
  capabilities: { search: true, fetch: false },
  connection: { apiKey: { required: true, env: [PERPLEXITY_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new PerplexityProvider(creds.apiKey ?? "", creds.headers?.api, runtime?.proxy),
} as const;

interface PerplexityRawResult {
  title?: string;
  url?: string;
  snippet?: string;
  date?: string | null;
  last_updated?: string | null;
}

interface PerplexityRawResponse {
  results?: PerplexityRawResult[];
  id?: string;
  server_time?: string | null;
}

function normalizePerplexityResults(results: PerplexityRawResult[]): SearchResult[] {
  return toSearchResults(results, (r) => ({ title: r.title, url: r.url, snippet: r.snippet }));
}

export class PerplexityProvider implements SearchProvider {
  readonly name = PERPLEXITY_PROVIDER_META.name;
  readonly label = PERPLEXITY_PROVIDER_META.label;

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
    const res = await this.request(PERPLEXITY_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        query,
        max_results: maxResults,
      }),
      signal,
    });

    const raw = await readApiJson<PerplexityRawResponse>(res, this.label, "Search");
    return { results: normalizePerplexityResults(raw.results ?? []) };
  }
}
