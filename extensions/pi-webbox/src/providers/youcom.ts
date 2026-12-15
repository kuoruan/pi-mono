import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchResponse,
} from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";
import {
  defineSearchFilter,
  SHARED_LANGUAGES,
  SHARED_LOCATIONS,
} from "#src/support/search-filters.ts";

const YOUCOM_SEARCH_URL = "https://ydc-index.io/v1/search";
const YOUCOM_CONTENTS_URL = "https://ydc-index.io/v1/contents";
const YOUCOM_API_KEY_ENV_VAR = "YOUCOM_API_KEY";
const YDC_API_KEY_ENV_VAR = "YDC_API_KEY";
const YOUCOM_PROVIDER_NAME = "youcom";
const YOUCOM_PROVIDER_LABEL = "You.com";

const youcomFilter = defineSearchFilter(YOUCOM_PROVIDER_NAME, {
  language: {
    allowed: new Set([...SHARED_LANGUAGES, "el"]),
    uppercase: true,
  },
  region: {
    allowed: new Set(SHARED_LOCATIONS.map((code) => code.toUpperCase())),
  },
});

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

export const YOUCOM_PROVIDER_META = {
  name: YOUCOM_PROVIDER_NAME,
  label: YOUCOM_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [YOUCOM_API_KEY_ENV_VAR, YDC_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    features: {
      recency: true,
      includeDomains: true,
      excludeDomains: true,
      language: true,
      region: true,
    },
    validateOptions: (options) => youcomFilter.assertOptions(options),
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, recency, includeDomains, excludeDomains, language, region } =
        context;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const languageParameter = language ? youcomFilter.language(language) : undefined;
      const regionParameter = region ? youcomFilter.region(region) : undefined;
      const res = await request(YOUCOM_SEARCH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": apiKey,
        },
        body: JSON.stringify({
          query,
          count: maxResults,
          ...(recency ? { freshness: recency } : {}),
          ...(includeDomains?.length ? { include_domains: includeDomains } : {}),
          ...(excludeDomains?.length ? { exclude_domains: excludeDomains } : {}),
          ...(languageParameter ? { language: languageParameter } : {}),
          ...(regionParameter ? { country: regionParameter } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<YouComSearchResponse>(res, YOUCOM_PROVIDER_LABEL, "Search");
      return {
        results: toSearchResults(raw.results?.web ?? [], (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.snippets?.[0] ?? r.description,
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
      const res = await request(YOUCOM_CONTENTS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": apiKey,
        },
        body: JSON.stringify({
          urls: [url],
          formats: ["markdown"],
        }),
        signal,
      });

      const raw = await readApiJson<YouComContentsResponseItem[]>(
        res,
        YOUCOM_PROVIDER_LABEL,
        "Fetch",
      );
      const item = raw[0];

      if (!item?.markdown) {
        throw emptyContentError(YOUCOM_PROVIDER_LABEL, url);
      }

      return {
        text: item.markdown,
        title: item.title || undefined,
        contentType: "text/markdown",
      };
    },
  },
} as const satisfies ProviderDefinition;
