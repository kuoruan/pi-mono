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
import { isNullOrUndef } from "#src/support/values.ts";

const LINKUP_API_URL = "https://api.linkup.so/v1";
const LINKUP_API_KEY_ENV_VAR = "LINKUP_API_KEY";
const LINKUP_PROVIDER_NAME = "linkup";
const LINKUP_PROVIDER_LABEL = "Linkup";

interface LinkupSearchRow {
  /** `text` for a page result, `image` for the extra rows an image search adds. */
  type?: string;
  name?: string;
  url?: string;
  content?: string;
}

interface LinkupSearchResponse {
  results?: LinkupSearchRow[];
}

interface LinkupFetchResponse {
  markdown?: string;
  rawContent?: string;
  /** The type of `rawContent`, e.g. `html`; present only when it was returned. */
  contentType?: string;
}

export const LINKUP_PROVIDER_META = {
  name: LINKUP_PROVIDER_NAME,
  label: LINKUP_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [LINKUP_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: {
      supportedKeys: ["recency", "includeDomains", "excludeDomains"],
    },
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, includeDomains, excludeDomains } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const res = await request(`${LINKUP_API_URL}/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          // The REST field is `q`; only the SDKs call it `query`.
          q: query,
          depth: "standard",
          outputType: "searchResults",
          maxResults,
          ...(recency ? { fromDate: recencyStartDate(recency) } : {}),
          ...(includeDomains?.length ? { includeDomains } : {}),
          ...(excludeDomains?.length ? { excludeDomains } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<LinkupSearchResponse>(
        res,
        LINKUP_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      // Keep only the page results the search was asked for.
      const pages = asRows(raw.results).filter(
        (row): row is LinkupSearchRow =>
          !isNullOrUndef(row) && row.type !== "image" && Boolean(row.url),
      );
      return {
        results: toSearchResults(pages, (row) => ({
          title: row.name,
          url: row.url,
          snippet: row.content,
        })),
      };
    },
  },
  fetch: {
    /**
     * `raw` asks for the page's own content, which Linkup returns beside the
     * media type it found; every other format takes its Markdown.
     *
     * @param url - The page to fetch.
     * @param format - How the caller wants the body represented.
     * @param context - The call context: credentials, runtime, options and cancellation.
     * @returns The page body and the media type it arrived as.
     */
    async run(url: string, format: FetchFormat, context: FetchCallContext): Promise<FetchResponse> {
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const wantsRaw = format === "raw";
      const res = await request(`${LINKUP_API_URL}/fetch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ url, includeRawContent: wantsRaw }),
        signal: context.signal,
      });

      const raw = await readApiJson<LinkupFetchResponse>(
        res,
        LINKUP_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      // The media type Linkup reports is short (`html`), not a MIME type, and only
      // HTML is worth handing back unprocessed; anything else keeps its Markdown.
      if (wantsRaw && raw.rawContent && raw.contentType === "html") {
        return { text: raw.rawContent, contentType: "text/html" };
      }
      if (!raw.markdown) throw emptyContentError(LINKUP_PROVIDER_LABEL, url);

      return { text: raw.markdown, contentType: "text/markdown" };
    },
  },
} as const satisfies ProviderDefinition;
