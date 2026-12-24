import type {
  FetchCallContext,
  FetchFormat,
  FetchResponse,
  ProviderDefinition,
  SearchCallContext,
  SearchResponse,
} from "#src/catalog/types.ts";
import { providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";
import { recencyStartDate } from "#src/support/recency.ts";

const KAGI_API_URL = "https://kagi.com/api/v1";
const KAGI_API_KEY_ENV_VAR = "KAGI_API_KEY";
const KAGI_PROVIDER_NAME = "kagi";
const KAGI_PROVIDER_LABEL = "Kagi";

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

export const KAGI_PROVIDER_META = {
  name: KAGI_PROVIDER_NAME,
  label: KAGI_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [KAGI_API_KEY_ENV_VAR] } },
  headers: { api: true },
  search: {
    filters: {
      supportedKeys: ["recency", "region"],
    },
    async run(query: string, context: SearchCallContext): Promise<SearchResponse> {
      const { maxResults, signal, filters } = context;
      const { recency, region } = filters;
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const requestFilters = {
        ...(recency ? { after: recencyStartDate(recency) } : {}),
        ...(region ? { region } : {}),
      };
      const res = await request(`${KAGI_API_URL}/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query,
          limit: maxResults,
          ...(Object.keys(requestFilters).length ? { filters: requestFilters } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<KagiSearchResponse>(
        res,
        KAGI_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      return {
        results: toSearchResults(raw.data?.search, (row) => ({
          title: row.title,
          url: row.url,
          snippet: row.snippet,
        })),
      };
    },
  },
  fetch: {
    /**
     * Kagi's Extract API answers with Markdown and has no unprocessed-body mode,
     * so every format reports the same media type.
     *
     * @param url - The page to extract.
     * @param _format - Ignored: Kagi returns Markdown whatever was asked for.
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
      const res = await request(`${KAGI_API_URL}/extract`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ pages: [{ url }] }),
        signal: context.signal,
      });

      const raw = await readApiJson<KagiExtractResponse>(
        res,
        KAGI_PROVIDER_LABEL,
        "Fetch",
        context.signal,
      );
      const page = raw.data?.[0];
      // A page the vendor could not read comes back as a 200 with the reason on
      // the page itself, not as an API error.
      if (page?.error) {
        throw new Error(`${KAGI_PROVIDER_LABEL} Fetch API error: ${page.error}`);
      }
      if (!page?.markdown) throw emptyContentError(KAGI_PROVIDER_LABEL, url);

      return { text: page.markdown, contentType: "text/markdown" };
    },
  },
} as const satisfies ProviderDefinition;
