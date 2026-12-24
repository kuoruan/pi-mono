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
import { emptyContentError, readApiJson } from "#src/support/http.ts";
import { recencyDateWindow } from "#src/support/recency.ts";
import { defineSearchFilter } from "#src/support/search-filters.ts";

// The platform is served from regional hosts with identical endpoint
// paths: `.ai` is the default, `.cn` serves the mainland.
export const KIMI_DEFAULT_URL = "https://api.moonshot.ai";
const KIMI_API_KEY_ENV_VAR = "MOONSHOT_API_KEY";
const KIMI_URL_ENV_VAR = "KIMI_BASE_URL";
const KIMI_PROVIDER_NAME = "kimi";
const KIMI_PROVIDER_LABEL = "Kimi";
// `limit` is 1–20 on this API; the tool's default (5) is already inside it.
const KIMI_MAX_RESULTS = 20;

const kimiFilter = defineSearchFilter(KIMI_PROVIDER_NAME, {
  additionalKeys: ["recency"],
  maxIncludeDomains: 5,
});

interface KimiRow {
  title?: string;
  url?: string;
  snippet?: string;
  text?: string;
}

interface KimiSearchResponse {
  search_results?: KimiRow[];
}

interface KimiFetchResponse {
  markdown?: string;
  title?: string;
}

/** Kimi's Basic Search and URL Fetch: two plain JSON endpoints. */
export const KIMI_PROVIDER_META = {
  name: KIMI_PROVIDER_NAME,
  label: KIMI_PROVIDER_LABEL,
  connection: {
    apiKey: { required: true, env: [KIMI_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [KIMI_URL_ENV_VAR], default: KIMI_DEFAULT_URL },
  },
  headers: { api: true },
  search: {
    filters: kimiFilter.policy,
    /**
     * @param query - The search query.
     * @param context - The search options, credentials and cancellation.
     * @returns The results the tool reports.
     */
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains } = filters;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const usesFilters = Boolean(recency || includeDomains?.length);
      const window = recency ? recencyDateWindow(recency) : undefined;
      const res = await request(`${baseUrl}/v1/tools/${usesFilters ? "search_pro" : "search"}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        // The field is `text_query`, not `query`.
        body: JSON.stringify({
          text_query: query,
          limit: Math.min(maxResults, KIMI_MAX_RESULTS),
          ...(includeDomains?.length ? { sites: includeDomains } : {}),
          ...(window ? { time_window: window } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<KimiSearchResponse>(
        res,
        KIMI_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      // `text` is the page body, sent only when the request asked for it; the
      // summary is what a result carries otherwise.
      return {
        results: toSearchResults(raw.search_results, (row) => ({
          title: row.title,
          url: row.url,
          snippet: row.snippet || row.text,
        })),
      };
    },
  },
  fetch: {
    /**
     * The Fetch API answers with the page's Markdown, so every format reports the
     * same media type.
     *
     * @param url - The page to fetch.
     * @param _format - Ignored: the API returns Markdown whatever was asked for.
     * @param context - The call context: credentials, runtime, options and cancellation.
     * @returns The page body and its title.
     */
    async run(
      url: string,
      _format: FetchFormat,
      context: FetchCallContext,
    ): Promise<FetchResponse> {
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(`${baseUrl}/v1/tools/fetch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ url }),
        signal: context.signal,
      });

      const raw = await readApiJson<KimiFetchResponse>(
        res,
        KIMI_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      if (!raw.markdown) throw emptyContentError(KIMI_PROVIDER_LABEL, url);
      return {
        text: raw.markdown,
        ...(raw.title ? { title: raw.title } : {}),
        contentType: "text/markdown",
      };
    },
  },
} as const satisfies ProviderDefinition;
