import type { ProviderDefinition, SearchCallContext, SearchResponse } from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

const DEEPSEEK_API_URL = "https://api.deepseek.com";
const DEEPSEEK_API_KEY_ENV_VAR = "DEEPSEEK_API_KEY";
const DEEPSEEK_PROVIDER_NAME = "deepseek";
const DEEPSEEK_PROVIDER_LABEL = "DeepSeek";
// The API's own ceiling: a larger `count` is refused rather than clamped.
const DEEPSEEK_MAX_RESULTS = 50;

/** One row of the search API's `results`, as the vendor names the fields. */
interface DeepSeekRow {
  title?: string;
  url?: string;
  snippet?: string;
  summary?: string;
}

interface DeepSeekSearchResponse {
  results?: DeepSeekRow[];
}

/**
 * DeepSeek's own search engine, through the Search API. Its Fetch API is not
 * wired because its response contract is undocumented.
 */
export const DEEPSEEK_PROVIDER_META = {
  name: DEEPSEEK_PROVIDER_NAME,
  label: DEEPSEEK_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [DEEPSEEK_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    /**
     * @param query - The search query.
     * @param context - The search options, credentials and cancellation.
     * @returns The results the tool reports.
     */
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal } = context;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(`${DEEPSEEK_API_URL}/v1/tools/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ query, count: Math.min(maxResults, DEEPSEEK_MAX_RESULTS) }),
        signal,
      });

      const raw = await readApiJson<DeepSeekSearchResponse>(
        res,
        DEEPSEEK_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      // `summary` is the passage written for a model; `snippet` is the short one
      // for a result list, kept when no summary came back.
      return {
        results: toSearchResults(raw.results, (row) => ({
          title: row.title,
          url: row.url,
          snippet: row.summary || row.snippet,
        })),
      };
    },
  },
} as const satisfies ProviderDefinition;
