import type {
  ProviderDefinition,
  SearchCallContext,
  SearchFilters,
  SearchResponse,
} from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";
import { defineSearchFilter, SHARED_LANGUAGES } from "#src/support/search-filters.ts";

const BRAVE_SEARCH_API_URL = "https://api.search.brave.com/res/v1/web/search";
const BRAVE_API_KEY_ENV_VAR = "BRAVE_SEARCH_API_KEY";
const BRAVE_PROVIDER_NAME = "brave";
const BRAVE_PROVIDER_LABEL = "Brave";
const BRAVE_FRESHNESS: Record<NonNullable<SearchFilters["recency"]>, string> = {
  day: "pd",
  week: "pw",
  month: "pm",
  year: "py",
};

const braveFilter = defineSearchFilter(BRAVE_PROVIDER_NAME, {
  additionalKeys: ["recency", "region"],
  language: {
    aliases: { zh: "zh-hans", ja: "jp" },
    allowed: new Set(SHARED_LANGUAGES),
  },
});

interface BraveWebResult {
  title?: string;
  url?: string;
  description?: string;
}

interface BraveRawResponse {
  web?: { results?: BraveWebResult[] };
}

export const BRAVE_PROVIDER_META = {
  name: BRAVE_PROVIDER_NAME,
  label: BRAVE_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [BRAVE_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: braveFilter.policy,
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, language, region } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const url = new URL(BRAVE_SEARCH_API_URL);
      url.searchParams.set("q", query);
      url.searchParams.set("count", String(maxResults));
      if (recency) url.searchParams.set("freshness", BRAVE_FRESHNESS[recency]);
      if (language) url.searchParams.set("search_lang", braveFilter.language(language));
      if (region) url.searchParams.set("country", braveFilter.region(region));

      const res = await request(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip",
          "X-Subscription-Token": apiKey,
        },
        signal,
      });

      const raw = await readApiJson<BraveRawResponse>(
        res,
        BRAVE_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      return {
        results: toSearchResults(raw.web?.results, (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.description,
        })),
      };
    },
  },
} as const satisfies ProviderDefinition;
