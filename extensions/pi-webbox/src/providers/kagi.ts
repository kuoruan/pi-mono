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

const KAGI_API_URL = "https://kagi.com/api/v1";
const KAGI_API_KEY_ENV_VAR = "KAGI_API_KEY";

export const KAGI_PROVIDER_META: ProviderMeta = {
  name: "kagi",
  label: "Kagi",
  capabilities: { search: true, fetch: true },
  connection: { apiKey: { required: true, env: [KAGI_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new KagiProvider(creds.apiKey ?? "", creds.headers?.api, runtime?.proxy),
};

interface KagiSearchRow {
  url?: string;
  title?: string;
  snippet?: string;
}

/**
 * Kagi groups results by workload under `data`, and only the populated groups
 * are present. The web group is all a search tool needs.
 */
interface KagiSearchResponse {
  data?: { search?: KagiSearchRow[] };
}

interface KagiExtractPage {
  url?: string;
  markdown?: string;
  error?: string;
}

interface KagiExtractResponse {
  data?: KagiExtractPage[];
}

/**
 * Maps Kagi's rows onto the tool's shape.
 *
 * @param rows - The `data.search` rows.
 * @returns The results the tool reports.
 */
function normalizeKagiResults(rows: KagiSearchRow[]): SearchResult[] {
  return toSearchResults(rows, (row) => ({ title: row.title, url: row.url, snippet: row.snippet }));
}

export class KagiProvider implements FullProvider {
  readonly name = KAGI_PROVIDER_META.name;
  readonly label = KAGI_PROVIDER_META.label;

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
    const res = await this.request(`${KAGI_API_URL}/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ query, limit: maxResults }),
      signal,
    });

    const raw = await readApiJson<KagiSearchResponse>(res, this.label, "Search");
    return { results: normalizeKagiResults(raw.data?.search ?? []) };
  }

  /**
   * Kagi's Extract API answers with Markdown and has no unprocessed-body mode,
   * so every format reports the same media type.
   *
   * @param url - The page to extract.
   * @param _format - Ignored: Kagi returns Markdown whatever was asked for.
   * @param context - The call's cancellation signal.
   * @returns The extracted Markdown.
   */
  async fetch(url: string, _format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const res = await this.request(`${KAGI_API_URL}/extract`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ pages: [{ url }] }),
      signal: context.signal,
    });

    const raw = await readApiJson<KagiExtractResponse>(res, this.label, "Fetch");
    const page = raw.data?.[0];
    // A page the vendor could not read comes back as a 200 with the reason on
    // the page itself, not as an API error.
    if (page?.error) throw new Error(`${this.label} Fetch API error: ${page.error}`);
    if (!page?.markdown) throw emptyContentError(this.label, url);

    return { text: page.markdown, contentType: "text/markdown" };
  }
}
