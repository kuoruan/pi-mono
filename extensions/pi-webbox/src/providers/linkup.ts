import type {
  FetchContext,
  FetchFormat,
  FetchResponse,
  FullProvider,
  ProviderCredentials,
  ProviderMeta,
  ProviderRuntime,
  SearchContext,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { createVendorRequest, emptyContentError, readApiJson } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { toSearchResults } from "#src/support/search-result.ts";

const LINKUP_API_URL = "https://api.linkup.so/v1";
const LINKUP_API_KEY_ENV_VAR = "LINKUP_API_KEY";

export const LINKUP_PROVIDER_META: ProviderMeta = {
  name: "linkup",
  label: "Linkup",
  capabilities: { search: true, fetch: true },
  connection: { apiKey: { required: true, env: [LINKUP_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new LinkupProvider(creds.apiKey ?? "", creds.headers?.api, runtime?.proxy),
};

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

/**
 * Maps Linkup's rows onto the tool's shape, keeping only the page results the
 * search was asked for.
 *
 * @param rows - The response's `results`.
 * @returns The results the tool reports.
 */
function normalizeLinkupResults(rows: LinkupSearchRow[]): SearchResult[] {
  const pages = rows.filter((row) => row.type !== "image" && row.url);
  return toSearchResults(pages, (row) => ({ title: row.name, url: row.url, snippet: row.content }));
}

export class LinkupProvider implements FullProvider {
  readonly name = LINKUP_PROVIDER_META.name;
  readonly label = LINKUP_PROVIDER_META.label;

  private readonly request;

  constructor(
    private readonly apiKey: string,
    headers?: Readonly<Record<string, string>>,
    proxy?: ProxySetting,
  ) {
    this.request = createVendorRequest(headers, proxy);
  }

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const res = await this.request(`${LINKUP_API_URL}/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        // The REST field is `q`; only the SDKs call it `query`.
        q: query,
        depth: "standard",
        outputType: "searchResults",
        maxResults,
      }),
      signal,
    });

    const raw = await readApiJson<LinkupSearchResponse>(res, this.label, "Search");
    return { results: normalizeLinkupResults(raw.results ?? []) };
  }

  /**
   * `raw` asks for the page's own content, which Linkup returns beside the
   * media type it found; every other format takes its Markdown.
   *
   * @param url - The page to fetch.
   * @param format - How the caller wants the body represented.
   * @param context - The call's cancellation signal.
   * @returns The page body and the media type it arrived as.
   */
  async fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const wantsRaw = format === "raw";
    const res = await this.request(`${LINKUP_API_URL}/fetch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ url, includeRawContent: wantsRaw }),
      signal: context.signal,
    });

    const raw = await readApiJson<LinkupFetchResponse>(res, this.label, "Fetch");
    // The media type Linkup reports is short (`html`), not a MIME type, and only
    // HTML is worth handing back unprocessed; anything else keeps its Markdown.
    if (wantsRaw && raw.rawContent && raw.contentType === "html") {
      return { text: raw.rawContent, contentType: "text/html" };
    }
    if (!raw.markdown) throw emptyContentError(this.label, url);

    return { text: raw.markdown, contentType: "text/markdown" };
  }
}
