import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchResponse,
} from "#src/catalog/types.ts";
import {
  providerApiKey,
  providerBaseUrl,
  providerRequest,
  toSearchResults,
} from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson, vendorFailure } from "#src/support/http.ts";
import { defineSearchFilter } from "#src/support/search-filters.ts";

export const FIRECRAWL_DEFAULT_URL = "https://api.firecrawl.dev";
const FIRECRAWL_API_KEY_ENV_VAR = "FIRECRAWL_API_KEY";
const FIRECRAWL_URL_ENV_VAR = "FIRECRAWL_API_URL";
const FIRECRAWL_PROVIDER_NAME = "firecrawl";
const FIRECRAWL_PROVIDER_LABEL = "Firecrawl";
const FIRECRAWL_TIME_RANGE: Record<NonNullable<SearchCallContext["recency"]>, string> = {
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};

const firecrawlFilter = defineSearchFilter(FIRECRAWL_PROVIDER_NAME, {
  forbidIncludeWithExclude: true,
});

interface FirecrawlSearchResult {
  title?: string;
  url?: string;
  description?: string;
}

interface FirecrawlSearchResponse {
  success?: boolean;
  data?: { web?: FirecrawlSearchResult[] };
  error?: string;
}

interface FirecrawlScrapeResponse {
  success?: boolean;
  data?: {
    markdown?: string;
    rawHtml?: string;
    metadata?: {
      title?: string;
      description?: string;
      language?: string;
      statusCode?: number;
    };
  };
  error?: string;
}

/**
 * Whether this call asks Firecrawl for the page's own HTML. Firecrawl has no
 * unprocessed-body mode, so `raw` gets the raw HTML — the least processed thing
 * it returns — and every other format gets its Markdown.
 *
 * @param format - How the caller wants the body represented.
 * @returns True when the call asks for the page's own HTML.
 */
function scrapeWantsHtml(format: FetchFormat): boolean {
  return format === "raw";
}

export const FIRECRAWL_PROVIDER_META = {
  name: FIRECRAWL_PROVIDER_NAME,
  label: FIRECRAWL_PROVIDER_LABEL,
  connection: {
    // The cloud API needs a key on every call; a self-hosted instance ignores
    // the token it is sent, so a key is still declared as required.
    apiKey: { required: true, env: [FIRECRAWL_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [FIRECRAWL_URL_ENV_VAR], default: FIRECRAWL_DEFAULT_URL },
  },
  headers: { api: true },
  search: {
    features: {
      recency: true,
      includeDomains: true,
      excludeDomains: true,
      region: true,
    },
    validateOptions: (options) => firecrawlFilter.assertOptions(options),
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, recency, includeDomains, excludeDomains, region } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(`${baseUrl}/v2/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query,
          limit: maxResults,
          ...(recency ? { tbs: FIRECRAWL_TIME_RANGE[recency] } : {}),
          ...(includeDomains?.length ? { includeDomains } : {}),
          ...(excludeDomains?.length ? { excludeDomains } : {}),
          ...(region ? { country: firecrawlFilter.region(region) } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<FirecrawlSearchResponse>(
        res,
        FIRECRAWL_PROVIDER_LABEL,
        "Search",
      );
      if (raw.success === false)
        throw vendorFailure(FIRECRAWL_PROVIDER_LABEL, "Search", raw, "search failed");
      return {
        results: toSearchResults(raw.data?.web, (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.description,
        })),
      };
    },
  },
  fetch: {
    async run(url: string, format: FetchFormat, context: FetchCallContext): Promise<FetchResponse> {
      const { signal } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const wantsHtml = scrapeWantsHtml(format);
      const res = await request(`${baseUrl}/v2/scrape`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          url,
          formats: [{ type: wantsHtml ? "rawHtml" : "markdown" }],
        }),
        signal,
      });

      const raw = await readApiJson<FirecrawlScrapeResponse>(
        res,
        FIRECRAWL_PROVIDER_LABEL,
        "Fetch",
      );

      if (!raw.success)
        throw vendorFailure(FIRECRAWL_PROVIDER_LABEL, "Fetch", raw, "scrape failed");

      const content = wantsHtml ? raw.data?.rawHtml : raw.data?.markdown;
      if (!content) {
        throw emptyContentError(FIRECRAWL_PROVIDER_LABEL, url);
      }

      return {
        text: content,
        title: raw.data?.metadata?.title || undefined,
        contentType: wantsHtml ? "text/html" : "text/markdown",
      };
    },
  },
} as const satisfies ProviderDefinition;
