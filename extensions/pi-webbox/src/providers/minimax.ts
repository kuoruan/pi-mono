import type { ProviderDefinition, SearchCallContext, SearchResponse } from "#src/catalog/types.ts";
import {
  providerApiKey,
  providerBaseUrl,
  providerRequest,
  toSearchResults,
} from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

// Regional hosts serve the same path: `.io` is the default, `.com` the
// mainland one.
export const MINIMAX_DEFAULT_URL = "https://api.minimax.io";
const MINIMAX_API_PATH = "/v1/coding_plan/search";
// The search endpoint takes the Token Plan credential; an ordinary model key
// may be refused. `MINIMAX_API_KEY` is the vendor's general name and is read
// second, as a fallback after the Token Plan key.
const MINIMAX_KEY_ENV_VARS = ["MINIMAX_CODE_PLAN_KEY", "MINIMAX_API_KEY"] as const;
const MINIMAX_URL_ENV_VAR = "MINIMAX_BASE_URL";
const MINIMAX_PROVIDER_NAME = "minimax";
const MINIMAX_PROVIDER_LABEL = "MiniMax";
// `count` is 1–10; the vendor may still return more rows.
const MINIMAX_MAX_RESULTS = 10;

interface MinimaxRow {
  title?: string;
  link?: string;
  snippet?: string;
}

interface MinimaxSearchResponse {
  organic?: MinimaxRow[];
}

/** MiniMax's web search: one JSON endpoint, results under `organic`. */
export const MINIMAX_PROVIDER_META = {
  name: MINIMAX_PROVIDER_NAME,
  label: MINIMAX_PROVIDER_LABEL,
  connection: {
    apiKey: { required: true, env: MINIMAX_KEY_ENV_VARS },
    baseUrl: { required: true, env: [MINIMAX_URL_ENV_VAR], default: MINIMAX_DEFAULT_URL },
  },
  headers: { api: true },
  search: {
    /**
     * @param query - The search query.
     * @param context - The search options, credentials and cancellation.
     * @returns The results the tool reports.
     */
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(`${baseUrl}${MINIMAX_API_PATH}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ query, count: Math.min(maxResults, MINIMAX_MAX_RESULTS) }),
        signal,
      });

      const raw = await readApiJson<MinimaxSearchResponse>(
        res,
        MINIMAX_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      // The API may answer with more rows than `count` when it has them; the
      // tool trims the final list to the caller's size.
      return {
        results: toSearchResults(raw.organic, (row) => ({
          title: row.title,
          url: row.link,
          snippet: row.snippet,
        })),
      };
    },
  },
} as const satisfies ProviderDefinition;
