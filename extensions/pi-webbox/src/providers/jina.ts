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
import { apiError, emptyContentError, readApiJson, readResponseText } from "#src/support/http.ts";
import { defineSearchFilter } from "#src/support/search-filters.ts";

export const JINA_DEFAULT_SEARCH_URL = "https://s.jina.ai";
export const JINA_DEFAULT_READER_URL = "https://r.jina.ai";
const JINA_API_KEY_ENV_VAR = "JINA_API_KEY";
const JINA_SEARCH_URL_ENV_VAR = "JINA_SEARCH_URL";
const JINA_READER_URL_ENV_VAR = "JINA_READER_URL";
const JINA_PROVIDER_NAME = "jina";
const JINA_PROVIDER_LABEL = "Jina";

const jinaFilter = defineSearchFilter(JINA_PROVIDER_NAME, {
  language: { aliases: { zh: "zh-cn", he: "iw", jv: "jw" } },
  region: { lowercase: true },
  maxIncludeDomains: 1,
});

interface JinaSearchResult {
  title?: string;
  url?: string;
  description?: string;
}

interface JinaSearchResponse {
  code?: number;
  status?: number;
  data?:
    | JinaSearchResult[]
    | {
        query?: string;
        total?: number;
        results?: JinaSearchResult[];
      };
}

export const JINA_PROVIDER_META = {
  name: JINA_PROVIDER_NAME,
  label: JINA_PROVIDER_LABEL,
  connection: {
    apiKey: { required: true, env: [JINA_API_KEY_ENV_VAR] },
    // Searching and reading are separate services, so each takes its own URL:
    // this is the per-capability form. These default to the vendor's hosts.
    baseUrl: {
      search: {
        required: true,
        env: [JINA_SEARCH_URL_ENV_VAR],
        default: JINA_DEFAULT_SEARCH_URL,
      },
      fetch: {
        required: true,
        env: [JINA_READER_URL_ENV_VAR],
        default: JINA_DEFAULT_READER_URL,
      },
    },
  },
  headers: { api: true },
  search: {
    features: {
      includeDomains: true,
      language: true,
      region: true,
    },
    validateOptions: (options) => jinaFilter.assertOptions(options),
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, includeDomains, language, region } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      // s.jina.ai takes the query as the URL path. `num` is 0–20; the result is
      // still sliced client-side so maxResults holds whatever the vendor does.
      const url = new URL(`${baseUrl}/${encodeURIComponent(query)}`);
      url.searchParams.set("num", String(maxResults));
      const site = includeDomains?.[0];
      if (site) url.searchParams.set("site", site);
      if (language) url.searchParams.set("hl", jinaFilter.language(language));
      if (region) url.searchParams.set("gl", jinaFilter.region(region));

      const res = await request(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal,
      });

      const raw = await readApiJson<JinaSearchResponse>(res, JINA_PROVIDER_LABEL, "Search");
      const results = toSearchResults(
        Array.isArray(raw.data) ? raw.data : (raw.data?.results ?? []),
        (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.description,
        }),
      ).slice(0, maxResults);
      return { results };
    },
  },
  fetch: {
    async run(
      url: string,
      _format: FetchFormat,
      context: FetchCallContext,
    ): Promise<FetchResponse> {
      const { signal } = context;
      const baseUrl = providerBaseUrl(context);
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      // No Accept header = Reader returns markdown by default. Setting
      // Accept: text/plain would strip formatting and contradict the
      // contentType: "text/markdown" we report below.
      const res = await request(`${baseUrl}/${url}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        signal,
      });

      if (!res.ok) throw await apiError(JINA_PROVIDER_LABEL, "Fetch", res);

      const text = await readResponseText(res, JINA_PROVIDER_LABEL, "Fetch");
      if (!text.trim()) {
        throw emptyContentError(JINA_PROVIDER_LABEL, url);
      }
      return {
        text,
        contentType: "text/markdown",
      };
    },
  },
} as const satisfies ProviderDefinition;
