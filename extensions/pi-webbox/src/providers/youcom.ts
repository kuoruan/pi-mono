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

const YOUCOM_SEARCH_URL = "https://ydc-index.io/v1/search";
const YOUCOM_CONTENTS_URL = "https://ydc-index.io/v1/contents";
const YOUCOM_API_KEY_ENV_VAR = "YOUCOM_API_KEY";
const YDC_API_KEY_ENV_VAR = "YDC_API_KEY";
export const YOUCOM_PROVIDER_META = {
  name: "youcom",
  label: "You.com",
  capabilities: { search: true, fetch: true },
  searchFeatures: { recency: true, includeDomains: true, excludeDomains: true },
  connection: { apiKey: { required: true, env: [YOUCOM_API_KEY_ENV_VAR, YDC_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new YouComProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
} as const;

interface YouComWebResult {
  url?: string;
  title?: string;
  description?: string;
  snippets?: string[];
}

interface YouComSearchResponse {
  results?: {
    web?: YouComWebResult[];
  };
}

interface YouComContentsResponseItem {
  url: string;
  title?: string;
  markdown?: string | null;
}

function normalizeYouComResults(results: YouComWebResult[]): SearchResult[] {
  return toSearchResults(results, (r) => ({
    title: r.title,
    url: r.url,
    snippet: r.snippets?.[0] ?? r.description,
  }));
}

export class YouComProvider extends VendorBackedProvider implements FullProvider {
  readonly name = YOUCOM_PROVIDER_META.name;
  readonly label = YOUCOM_PROVIDER_META.label;

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal, recency, includeDomains, excludeDomains } = context;
    const res = await this.request(YOUCOM_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": this.apiKey,
      },
      body: JSON.stringify({
        query,
        count: maxResults,
        ...(recency ? { freshness: recency } : {}),
        ...(includeDomains?.length ? { include_domains: includeDomains } : {}),
        ...(excludeDomains?.length ? { exclude_domains: excludeDomains } : {}),
      }),
      signal,
    });

    const raw = await readApiJson<YouComSearchResponse>(res, this.label, "Search");
    return { results: normalizeYouComResults(raw.results?.web ?? []) };
  }

  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    const res = await this.request(YOUCOM_CONTENTS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": this.apiKey,
      },
      body: JSON.stringify({
        urls: [url],
        formats: ["markdown"],
      }),
      signal,
    });

    const raw = await readApiJson<YouComContentsResponseItem[]>(res, this.label, "Fetch");
    const item = raw[0];

    if (!item?.markdown) {
      throw emptyContentError(this.label, url);
    }

    return {
      text: item.markdown,
      title: item.title || undefined,
      contentType: "text/markdown",
    };
  }
}
