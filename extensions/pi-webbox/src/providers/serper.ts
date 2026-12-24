import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchFilters,
  SearchResponse,
} from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";
import { defineSearchFilter } from "#src/support/search-filters.ts";

const SERPER_API_URL = "https://google.serper.dev/search";
/** The scrape API answers at its host root — there is no path after it. */
const SERPER_SCRAPE_URL = "https://scrape.serper.dev";
const SERPER_API_KEY_ENV_VAR = "SERPER_API_KEY";
const SERPER_PROVIDER_NAME = "serper";
const SERPER_PROVIDER_LABEL = "Serper";
const SERPER_TIME_RANGE: Record<NonNullable<SearchFilters["recency"]>, string> = {
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};

const serperFilter = defineSearchFilter(SERPER_PROVIDER_NAME, {
  additionalKeys: ["recency"],
  language: { aliases: { zh: "zh-cn" } },
  region: { lowercase: true },
});

interface SerperOrganicResult {
  title?: string;
  link?: string;
  snippet?: string;
}

interface SerperRawResponse {
  organic?: SerperOrganicResult[];
  message?: string;
}

interface SerperScrapeResponse {
  text?: string;
  markdown?: string;
  metadata?: { title?: string };
}

/** What one `fetch` format asks Serper for, and where the answer lands. */
interface ScrapeFormat {
  /** Whether the request turns the Markdown rendering on. */
  wantsMarkdown: boolean;
  /** The response field the content comes back in. */
  field: "text" | "markdown";
  contentType: string;
}

/**
 * Serper has no unprocessed-body mode: the scrape API always returns the page's
 * text and renders Markdown on request. So `raw` gets the text, the least
 * processed thing it returns, and the other formats get what they asked for.
 */
const SCRAPE_FORMATS: Record<FetchFormat, ScrapeFormat> = {
  text: { wantsMarkdown: false, field: "text", contentType: "text/plain" },
  markdown: { wantsMarkdown: true, field: "markdown", contentType: "text/markdown" },
  raw: { wantsMarkdown: false, field: "text", contentType: "text/plain" },
};

export const SERPER_PROVIDER_META = {
  name: SERPER_PROVIDER_NAME,
  label: SERPER_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [SERPER_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: serperFilter.policy,
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, language, region } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(SERPER_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": apiKey,
        },
        body: JSON.stringify({
          q: query,
          num: maxResults,
          ...(recency ? { tbs: SERPER_TIME_RANGE[recency] } : {}),
          ...(language ? { hl: serperFilter.language(language) } : {}),
          ...(region ? { gl: serperFilter.region(region) } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<SerperRawResponse>(
        res,
        SERPER_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      return {
        results: toSearchResults(raw.organic, (r) => ({
          title: r.title,
          url: r.link,
          snippet: r.snippet,
        })),
      };
    },
  },
  fetch: {
    async run(url: string, format: FetchFormat, context: FetchCallContext): Promise<FetchResponse> {
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const wants = SCRAPE_FORMATS[format];
      const res = await request(SERPER_SCRAPE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-KEY": apiKey,
        },
        body: JSON.stringify({
          url,
          includeMarkdown: wants.wantsMarkdown || undefined,
        }),
        signal: context.signal,
      });

      const raw = await readApiJson<SerperScrapeResponse>(
        res,
        SERPER_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      const content = raw[wants.field];
      if (!content) throw emptyContentError(SERPER_PROVIDER_LABEL, url);

      return {
        text: content,
        title: raw.metadata?.title || undefined,
        contentType: wants.contentType,
      };
    },
  },
} as const satisfies ProviderDefinition;
