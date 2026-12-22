import type { ProviderDefinition, SearchCallContext, SearchResponse } from "#src/catalog/types.ts";
import {
  providerApiKey,
  providerBaseUrl,
  providerRequest,
  toSearchResults,
} from "#src/providers/vendor.ts";
import { classifyHttpStatus, FetchError } from "#src/support/errors.ts";
import { capErrorBody, parseJsonBody, readErrorText } from "#src/support/http.ts";

export const MWMBL_DEFAULT_URL = "https://api.mwmbl.org";
const MWMBL_SEARCH_PATH = "/api/v2/search/";
const MWMBL_URL_ENV_VAR = "MWMBL_URL";
const MWMBL_API_KEY_ENV_VAR = "MWMBL_API_KEY";
const MWMBL_PROVIDER_NAME = "mwmbl";
const MWMBL_PROVIDER_LABEL = "Mwmbl";

// Limits are per IP for anonymous calls: 1,000/month at 1 req/s. A configured
// key raises the free quota to 2,000/month and identifies the caller.
const MWMBL_STATUS_HINTS: Partial<Record<number, string>> = {
  401: " (check MWMBL_API_KEY or apiKeys.mwmbl)",
  403: " (check MWMBL_API_KEY or apiKeys.mwmbl)",
  429: " (rate limit or monthly quota exceeded; see https://developer.mwmbl.org/)",
};

interface MwmblRawResult {
  title?: string;
  url?: string;
  content?: string;
}

interface MwmblRawResponse {
  results?: MwmblRawResult[];
}

async function searchApiError(res: Response): Promise<Error> {
  const body = await readErrorText(res);
  return new FetchError(
    classifyHttpStatus(res.status),
    `${MWMBL_PROVIDER_LABEL} Search API error (${res.status})${MWMBL_STATUS_HINTS[res.status] ?? ""}: ${capErrorBody(body)}`,
    { status: res.status },
  );
}

export const MWMBL_PROVIDER_META = {
  name: MWMBL_PROVIDER_NAME,
  label: MWMBL_PROVIDER_LABEL,
  connection: {
    apiKey: { required: false, env: [MWMBL_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [MWMBL_URL_ENV_VAR], default: MWMBL_DEFAULT_URL },
  },
  headers: { api: true },
  search: {
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { signal } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const url = new URL(`${baseUrl}${MWMBL_SEARCH_PATH}`);
      url.searchParams.set("q", query);
      const headers: Record<string, string> = { Accept: "application/json" };
      if (apiKey) headers["X-API-Key"] = apiKey;

      const res = await request(url.toString(), {
        method: "GET",
        headers,
        signal,
      });
      if (!res.ok) throw await searchApiError(res);
      const raw = await parseJsonBody<MwmblRawResponse>(res, MWMBL_PROVIDER_LABEL, "Search");
      return {
        results: toSearchResults(raw.results, (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.content,
        })),
      };
    },
  },
} as const satisfies ProviderDefinition;
