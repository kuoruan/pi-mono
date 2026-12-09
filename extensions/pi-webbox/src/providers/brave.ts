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

const BRAVE_SEARCH_API_URL = "https://api.search.brave.com/res/v1/web/search";
const BRAVE_API_KEY_ENV_VAR = "BRAVE_SEARCH_API_KEY";
export const BRAVE_PROVIDER_META = {
  name: "brave",
  label: "Brave",
  capabilities: { search: true, fetch: false },
  connection: { apiKey: { required: true, env: [BRAVE_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new BraveProvider(creds.apiKey ?? "", creds.headers?.api, runtime?.proxy),
} as const;

interface BraveWebResult {
  title?: string;
  url?: string;
  description?: string;
}

interface BraveRawResponse {
  web?: { results?: BraveWebResult[] };
}

function normalizeBraveResults(raw: BraveRawResponse): SearchResult[] {
  return toSearchResults(raw.web?.results ?? [], (r) => ({
    title: r.title,
    url: r.url,
    snippet: r.description,
  }));
}

export class BraveProvider implements SearchProvider {
  readonly name = BRAVE_PROVIDER_META.name;
  readonly label = BRAVE_PROVIDER_META.label;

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
    const url = new URL(BRAVE_SEARCH_API_URL);
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(maxResults));

    const res = await this.request(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "Accept-Encoding": "gzip",
        "X-Subscription-Token": this.apiKey,
      },
      signal,
    });

    const raw = await readApiJson<BraveRawResponse>(res, this.label, "Search");
    return { results: normalizeBraveResults(raw) };
  }
}
