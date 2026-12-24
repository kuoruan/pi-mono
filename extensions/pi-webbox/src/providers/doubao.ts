import type {
  ProviderDefinition,
  SearchCallContext,
  SearchFilters,
  SearchResponse,
} from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";
import { defineSearchFilter } from "#src/support/search-filters.ts";

// The search API's key-auth endpoint; the IAM-signed gateway is a second host
// and is not wired.
const DOUBAO_API_URL = "https://open.feedcoopapi.com/search_api";
const DOUBAO_API_KEY_ENV_VAR = "DOUBAO_API_KEY";
const DOUBAO_PROVIDER_NAME = "doubao";
const DOUBAO_PROVIDER_LABEL = "Doubao";
const DOUBAO_TIME_RANGE: Record<NonNullable<SearchFilters["recency"]>, string> = {
  day: "OneDay",
  week: "OneWeek",
  month: "OneMonth",
  year: "OneYear",
};

const doubaoFilter = defineSearchFilter(DOUBAO_PROVIDER_NAME, {
  additionalKeys: ["recency", "includeDomains"],
  maxExcludeDomains: 5,
});

interface DoubaoRow {
  Title?: string;
  Url?: string;
  Snippet?: string;
  Summary?: string;
  Content?: string;
}

interface DoubaoSearchResponse {
  Result?: {
    WebResults?: DoubaoRow[];
  } | null;
}

/**
 * ByteDance's Doubao Search, API-key mode. It also offers a page-fetch
 * endpoint, but its response contract is not published in the reference this
 * adapter was written against, so only search is wired.
 */
export const DOUBAO_PROVIDER_META = {
  name: DOUBAO_PROVIDER_NAME,
  label: DOUBAO_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [DOUBAO_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: doubaoFilter.policy,
    /**
     * @param query - The search query.
     * @param context - The search options, credentials and cancellation.
     * @returns The results the tool reports.
     */
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains, excludeDomains } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const filter = {
        ...(includeDomains?.length ? { Sites: includeDomains.join("|") } : {}),
        ...(excludeDomains?.length ? { BlockHosts: excludeDomains.join("|") } : {}),
      };
      const res = await request(`${DOUBAO_API_URL}/web_search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        // The request fields are PascalCase on this API.
        body: JSON.stringify({
          Query: query,
          SearchType: "web",
          Count: maxResults,
          ...(recency ? { TimeRange: DOUBAO_TIME_RANGE[recency] } : {}),
          ...(Object.keys(filter).length ? { Filter: filter } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<DoubaoSearchResponse>(
        res,
        DOUBAO_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      // The vendor documents `Snippet` as list-only and `Summary` as the passage
      // meant for a model; `Content` is the page body.
      return {
        results: toSearchResults(raw.Result?.WebResults, (row) => ({
          title: row.Title,
          url: row.Url,
          snippet: row.Summary || row.Snippet || row.Content,
        })),
      };
    },
  },
} as const satisfies ProviderDefinition;
