import type {
  FetchBatchCallContext,
  FetchItemOutcome,
  ProviderDefinition,
  SearchCallContext,
  SearchResponse,
} from "#src/catalog/types.ts";
import { parseAndAssertHttpUrl } from "#src/fetch/url-guard.ts";
import { asRows, providerApiKey, providerRequest, toSearchResults } from "#src/providers/vendor.ts";
import { asFetchError, errorCategory } from "#src/support/errors.ts";
import { emptyContentError, readApiJson } from "#src/support/http.ts";
import { isNullOrUndef } from "#src/support/values.ts";

const TAVILY_API_URL = "https://api.tavily.com/search";
const TAVILY_EXTRACT_API_URL = "https://api.tavily.com/extract";
const TAVILY_API_KEY_ENV_VAR = "TAVILY_API_KEY";
const TAVILY_PROVIDER_NAME = "tavily";
const TAVILY_PROVIDER_LABEL = "Tavily";
interface TavilyRawResult {
  title?: string;
  url?: string;
  content?: string;
}

interface TavilyRawResponse {
  results?: TavilyRawResult[];
  detail?: string;
  error?: string;
}

interface TavilyExtractResult {
  url?: string;
  raw_content?: string;
}

/** An extract request for one URL that Tavily could not read. */
interface TavilyFailedResult {
  url?: string;
  error?: string;
}

interface TavilyExtractResponse {
  results?: TavilyExtractResult[];
  failed_results?: TavilyFailedResult[];
}

export const TAVILY_PROVIDER_META = {
  name: TAVILY_PROVIDER_NAME,
  label: TAVILY_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [TAVILY_API_KEY_ENV_VAR] } },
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
      const res = await request(TAVILY_API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: maxResults,
          ...(recency ? { time_range: recency } : {}),
          ...(includeDomains?.length ? { include_domains: includeDomains } : {}),
          ...(excludeDomains?.length ? { exclude_domains: excludeDomains } : {}),
        }),
        signal,
      });

      const raw = await readApiJson<TavilyRawResponse>(
        res,
        TAVILY_PROVIDER_LABEL,
        "Search",
        context.signal,
      );
      return {
        results: toSearchResults(raw.results, (r) => ({
          title: r.title,
          url: r.url,
          snippet: r.content,
        })),
      };
    },
  },
  fetch: {
    maxBatch: 20,
    async runMany(
      urls: readonly string[],
      context: FetchBatchCallContext,
    ): Promise<readonly FetchItemOutcome[]> {
      if (urls.length === 0) return [];
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const excluded = new Map<string, FetchItemOutcome>();
      const sent: string[] = [];
      for (const url of urls) {
        try {
          parseAndAssertHttpUrl(url);
          sent.push(url);
        } catch (error) {
          excluded.set(url, { ok: false, url, error: asFetchError(error, TAVILY_PROVIDER_LABEL) });
        }
      }
      if (sent.length === 0) return [...excluded.values()];

      const requested = new Set(sent);
      const wantsMarkdown = context.format === "markdown";
      try {
        const res = await request(TAVILY_EXTRACT_API_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            urls: sent,
            format: wantsMarkdown ? "markdown" : "text",
          }),
          signal: context.signal,
        });

        const data = await readApiJson<TavilyExtractResponse>(
          res,
          TAVILY_PROVIDER_LABEL,
          "Fetch",
          context.signal,
        );
        const successes = new Map<string, TavilyExtractResult[]>();
        const failures = new Map<string, TavilyFailedResult[]>();
        for (const row of asRows(data.results)) {
          if (isNullOrUndef(row) || typeof row.url !== "string" || !requested.has(row.url)) {
            continue;
          }
          const existing = successes.get(row.url) ?? [];
          existing.push(row);
          successes.set(row.url, existing);
        }
        for (const row of asRows(data.failed_results)) {
          if (isNullOrUndef(row) || typeof row.url !== "string" || !requested.has(row.url)) {
            continue;
          }
          const existing = failures.get(row.url) ?? [];
          existing.push(row);
          failures.set(row.url, existing);
        }

        return urls.map((url): FetchItemOutcome => {
          const excludedOutcome = excluded.get(url);
          if (excludedOutcome) return excludedOutcome;
          const okRows = successes.get(url) ?? [];
          const failedRows = failures.get(url) ?? [];
          if (okRows.length === 1 && failedRows.length === 0) {
            const result = okRows[0];
            if (!result?.raw_content) {
              return { ok: false, url, error: emptyContentError(TAVILY_PROVIDER_LABEL, url) };
            }
            return {
              ok: true,
              url,
              response: {
                text: result.raw_content,
                contentType: wantsMarkdown ? "text/markdown" : "text/plain",
              },
            };
          }
          if (failedRows.length === 1 && okRows.length === 0) {
            const failed = failedRows[0];
            if (failed) {
              return {
                ok: false,
                url,
                error: new Error(
                  `${TAVILY_PROVIDER_LABEL} Fetch API error: extraction failed for ${failed.url ?? url}: ${failed.error ?? "unknown error"}`,
                ),
              };
            }
          }
          if (okRows.length === 0 && failedRows.length === 0) {
            return { ok: false, url, error: emptyContentError(TAVILY_PROVIDER_LABEL, url) };
          }
          return {
            ok: false,
            url,
            error: new Error(
              `${TAVILY_PROVIDER_LABEL} Fetch API error: conflicting extraction results for ${url}`,
            ),
          };
        });
      } catch (error) {
        if (context.signal?.aborted || errorCategory(error) === "cancelled") throw error;
        if (sent.length === urls.length) throw error;
        const failure = asFetchError(error, TAVILY_PROVIDER_LABEL);
        return urls.map(
          (url): FetchItemOutcome => excluded.get(url) ?? { ok: false, url, error: failure },
        );
      }
    },
  },
} as const satisfies ProviderDefinition;
