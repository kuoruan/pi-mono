import type { ProviderDefinition, SearchCallContext, SearchResponse } from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

const PERPLEXITY_API_URL = "https://api.perplexity.ai/search";
const PERPLEXITY_API_KEY_ENV_VAR = "PERPLEXITY_API_KEY";
const PERPLEXITY_PROVIDER_NAME = "perplexity";
const PERPLEXITY_PROVIDER_LABEL = "Perplexity";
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

export const PERPLEXITY_PROVIDER_META = {
  name: PERPLEXITY_PROVIDER_NAME,
  label: PERPLEXITY_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [PERPLEXITY_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: {
      supportedKeys: ["recency", "includeDomains", "excludeDomains", "language", "region"],
    },
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains, excludeDomains, language, region } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const domainFilter = [
        ...(includeDomains ?? []),
        ...(excludeDomains ?? []).map((domain) => `-${domain}`),
      ];
      const res = await request(PERPLEXITY_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query,
          max_results: maxResults,
          ...(recency ? { search_recency_filter: recency } : {}),
          ...(domainFilter.length ? { search_domain_filter: domainFilter } : {}),
          ...(language ? { search_language_filter: [language] } : {}),
          ...(region ? { country: region } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<PerplexityRawResponse>(
        res,
        PERPLEXITY_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      return {
        results: toSearchResults(raw.results, (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.snippet,
        })),
      };
    },
  },
} as const satisfies ProviderDefinition;
