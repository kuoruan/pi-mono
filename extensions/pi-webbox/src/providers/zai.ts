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

// The platform is served from regional hosts with the same paths: `api.z.ai` is
// the default, `open.bigmodel.cn` serves the mainland.
export const ZAI_DEFAULT_URL = "https://api.z.ai";
const ZAI_API_PATH = "/api/paas/v4";
// The key is the platform's own: its official SDK reads it from this name.
const ZAI_API_KEY_ENV_VAR = "ZAI_API_KEY";
const ZAI_URL_ENV_VAR = "ZAI_BASE_URL";
const ZAI_PROVIDER_NAME = "zai";
const ZAI_PROVIDER_LABEL = "Z.AI";
// `count` is 1–50; a larger value is refused rather than clamped.
const ZAI_MAX_RESULTS = 50;

interface ZaiRow {
  title?: string;
  link?: string;
  content?: string;
}

interface ZaiSearchResponse {
  search_result?: ZaiRow[];
}

interface ZaiReaderResponse {
  reader_result?: {
    title?: string;
    content?: string;
  };
}

/**
 * Z.AI's Web Search for results and its Web Reader for one page's body. Both
 * are plain JSON endpoints on the same host and key.
 */
export const ZAI_PROVIDER_META = {
  name: ZAI_PROVIDER_NAME,
  label: ZAI_PROVIDER_LABEL,
  connection: {
    apiKey: { required: true, env: [ZAI_API_KEY_ENV_VAR] },
    baseUrl: { required: true, env: [ZAI_URL_ENV_VAR], default: ZAI_DEFAULT_URL },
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
      const res = await request(`${baseUrl}${ZAI_API_PATH}/web_search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        // `search_engine` is left to the platform: it has several engines, and
        // which one answers is the vendor's choice, not the caller's.
        body: JSON.stringify({
          search_query: query,
          count: Math.min(maxResults, ZAI_MAX_RESULTS),
        }),
        signal,
      });

      const raw = await readApiJson<ZaiSearchResponse>(
        res,
        ZAI_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      return {
        results: toSearchResults(raw.search_result, (row) => ({
          title: row.title,
          url: row.link,
          snippet: row.content,
        })),
      };
    },
  },
  fetch: {
    /**
     * The Reader answers with the page's Markdown, so every format reports the
     * same media type.
     *
     * @param url - The page to read.
     * @param _format - Ignored: the Reader returns Markdown.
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
      const res = await request(`${baseUrl}${ZAI_API_PATH}/reader`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ url, return_format: "markdown" }),
        signal: context.signal,
      });

      const raw = await readApiJson<ZaiReaderResponse>(
        res,
        ZAI_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      const page = raw.reader_result;
      if (!page?.content) throw emptyContentError(ZAI_PROVIDER_LABEL, url);
      return {
        text: page.content,
        ...(page.title ? { title: page.title } : {}),
        contentType: "text/markdown",
      };
    },
  },
} as const satisfies ProviderDefinition;
