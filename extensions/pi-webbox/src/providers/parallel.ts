import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchResponse,
} from "#src/catalog/types.ts";
import { asRows, providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";
import { recencyStartDate } from "#src/support/recency.ts";
import { defineSearchFilter, SHARED_LOCATIONS } from "#src/support/search-filters.ts";

const PARALLEL_API_URL = "https://api.parallel.ai";
const PARALLEL_API_KEY_ENV_VAR = "PARALLEL_API_KEY";
const PARALLEL_PROVIDER_NAME = "parallel";
const PARALLEL_PROVIDER_LABEL = "Parallel";

const parallelFilter = defineSearchFilter(PARALLEL_PROVIDER_NAME, {
  additionalKeys: ["recency", "includeDomains", "excludeDomains"],
  region: {
    lowercase: true,
    allowed: new Set([...SHARED_LOCATIONS, "gr"]),
  },
});

interface ParallelResult {
  url?: string;
  title?: string | null;
  excerpts?: string[];
  full_content?: string;
}

interface ParallelSearchResponse {
  results?: ParallelResult[];
}

interface ParallelError {
  url?: string;
  error_type?: string;
  content?: string;
}

interface ParallelExtractResponse {
  results?: ParallelResult[];
  errors?: ParallelError[];
}

/**
 * The headers every request carries: JSON and the key. Parallel reads its key
 * from `x-api-key` rather than the Authorization header.
 *
 * @param apiKey - The resolved API key.
 * @returns A fresh header map for one request.
 */
function parallelHeaders(apiKey: string): Record<string, string> {
  return { "Content-Type": "application/json", "x-api-key": apiKey };
}

export const PARALLEL_PROVIDER_META = {
  name: PARALLEL_PROVIDER_NAME,
  label: PARALLEL_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [PARALLEL_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: parallelFilter.policy,
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains, excludeDomains, region } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const sourcePolicy = {
        ...(includeDomains?.length ? { include_domains: includeDomains } : {}),
        ...(excludeDomains?.length ? { exclude_domains: excludeDomains } : {}),
        ...(recency ? { after_date: recencyStartDate(recency) } : {}),
      };
      const res = await request(`${PARALLEL_API_URL}/v1/search`, {
        method: "POST",
        headers: parallelHeaders(apiKey),
        body: JSON.stringify({
          search_queries: [query],
          // These are the only fields the API accepts at this level; every knob
          // about how many results come back lives under `advanced_settings`.
          advanced_settings: {
            max_results: maxResults,
            ...(Object.keys(sourcePolicy).length ? { source_policy: sourcePolicy } : {}),
            ...(region ? { location: parallelFilter.region(region) } : {}),
          },
        }),
        signal,
      });

      const raw = await readApiJson<ParallelSearchResponse>(
        res,
        PARALLEL_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      // Each row carries a list of excerpts rather than one snippet, so they are
      // joined in reading order.
      return {
        results: toSearchResults(raw.results, (row) => ({
          title: row.title,
          url: row.url,
          snippet: asRows(row.excerpts)
            .filter((excerpt): excerpt is string => typeof excerpt === "string")
            .join(" ")
            .trim(),
        })),
      };
    },
  },
  fetch: {
    /**
     * Parallel returns Markdown for extracted pages and has no unprocessed-body
     * mode, so every format reports the same media type.
     *
     * @param url - The page to extract.
     * @param _format - Ignored: Parallel returns Markdown whatever was asked for.
     * @param context - The call context: credentials, runtime, options and cancellation.
     * @returns The extracted Markdown.
     */
    async run(
      url: string,
      _format: FetchFormat,
      context: FetchCallContext,
    ): Promise<FetchResponse> {
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(`${PARALLEL_API_URL}/v1/extract`, {
        method: "POST",
        headers: parallelHeaders(apiKey),
        body: JSON.stringify({
          urls: [url],
          advanced_settings: { full_content: true },
        }),
        signal: context.signal,
      });

      const raw = await readApiJson<ParallelExtractResponse>(
        res,
        PARALLEL_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      const page = asRows(raw.results)[0];
      const content = page?.full_content;
      if (!content) {
        // A page that could not be read arrives in `errors` beside a 200.
        const failure = asRows(raw.errors)[0];
        if (failure) {
          throw new Error(
            `${PARALLEL_PROVIDER_LABEL} Fetch API error: ${failure.content ?? failure.error_type ?? "extract failed"}`,
          );
        }
        throw emptyContentError(PARALLEL_PROVIDER_LABEL, url);
      }

      return { text: content, title: page?.title || undefined, contentType: "text/markdown" };
    },
  },
} as const satisfies ProviderDefinition;
