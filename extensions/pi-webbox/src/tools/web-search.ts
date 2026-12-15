/**
 * `web_search` — the tool registration, its parameter schema, and its render.
 *
 * The provider enum in the schema is built from the *current* config, which is
 * why `/webbox` re-registers this tool when a save leaves the tool set alone:
 * Pi replaces a re-registered definition, so the model sees the new provider
 * list without a restart. When the save changes the set, a restart is the only
 * way to unregister, and the command says so instead.
 */

import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { findProvider } from "#src/catalog/registry.ts";
import type {
  SearchOptions,
  SearchProvider,
  SearchRecency,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { readConfig } from "#src/config/config.ts";
import { getVisibleProviderNames, instantiateProvider } from "#src/config/instantiate.ts";
import { providerChainOf } from "#src/config/slots.ts";
import type { WebboxSession } from "#src/session.ts";
import { mapWithConcurrency } from "#src/support/concurrency.ts";
import {
  asFetchError,
  attemptMadeRequest,
  FetchError,
  isFallbackEligible,
  type ProviderAttempt,
  resolutionError,
} from "#src/support/errors.ts";
import { hostOf } from "#src/support/url.ts";

import { DEFAULT_WEB_SEARCH_GUIDELINES, DEFAULT_WEB_SEARCH_SNIPPET } from "./defaults.ts";
import { providerParameter } from "./provider-param.ts";
import { renderCallLine, renderErrorLine, renderPartialLine, withBackend } from "./render.ts";
import type { TextToolResult } from "./result.ts";

const MIN_SEARCH_RESULTS = 1;
const MAX_SEARCH_RESULTS = 10;
const DEFAULT_SEARCH_RESULTS = 5;
const MAX_BATCH_QUERIES = 5;
const BATCH_CONCURRENCY = 3;
const MAX_FILTER_DOMAINS = 10;
const RECENCY_VALUES: readonly SearchRecency[] = ["day", "week", "month", "year"];
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function clampSearchResultCount(requested: number | undefined): number {
  return Math.min(
    Math.max(requested ?? DEFAULT_SEARCH_RESULTS, MIN_SEARCH_RESULTS),
    MAX_SEARCH_RESULTS,
  );
}

function formatSearchResultsBody(query: string, response: SearchResponse): string {
  let text = `**Search results for "${query}":**\n\n`;
  response.results.forEach((r, i) => {
    text += `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.snippet}\n\n`;
  });
  return text.trimEnd();
}

/** What `web_search` reports in `details`; the renderer and the tests read it. */
export interface SearchDetails {
  query: string;
  backend: string;
  resultCount: number;
  results?: SearchResult[];
  attempts?: ProviderAttempt[];
  fallbackUsed?: boolean;
}

export interface BatchSearchQueryResult {
  query: string;
  status: "ok";
  backend: string;
  resultCount: number;
  results?: SearchResult[];
  attempts?: ProviderAttempt[];
  fallbackUsed?: boolean;
}

export interface BatchSearchQueryError {
  query: string;
  status: "error";
  backend: string;
  error: string;
  attempts?: ProviderAttempt[];
  fallbackUsed?: boolean;
}

export type BatchSearchOutcome = BatchSearchQueryResult | BatchSearchQueryError;

export interface BatchSearchDetails {
  batch: true;
  backend: string;
  queryCount: number;
  resultCount: number;
  queries: BatchSearchOutcome[];
}

export type SearchToolDetails = SearchDetails | BatchSearchDetails;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeFilterDomains(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${field} must be an array of domain names`);
  const domains: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`${field} must contain non-empty domain names`);
    }
    const domain = entry.trim().toLowerCase();
    if (!DOMAIN_PATTERN.test(domain)) {
      throw new Error(
        `Invalid domain in ${field}: "${entry}". Use a hostname such as example.com.`,
      );
    }
    if (!domains.includes(domain)) domains.push(domain);
  }
  if (domains.length > MAX_FILTER_DOMAINS) {
    throw new Error(`${field} accepts at most ${MAX_FILTER_DOMAINS} domains`);
  }
  return domains.length > 0 ? domains : undefined;
}

function normalizeSearchOptions(params: {
  recency?: unknown;
  include_domains?: unknown;
  exclude_domains?: unknown;
}): SearchOptions {
  const options: SearchOptions = {};
  if (params.recency !== undefined) {
    if (
      typeof params.recency !== "string" ||
      !RECENCY_VALUES.includes(params.recency as SearchRecency)
    ) {
      throw new Error(`recency must be one of: ${RECENCY_VALUES.join(", ")}`);
    }
    options.recency = params.recency as SearchRecency;
  }
  const includeDomains = normalizeFilterDomains(params.include_domains, "include_domains");
  if (includeDomains) options.includeDomains = includeDomains;
  const excludeDomains = normalizeFilterDomains(params.exclude_domains, "exclude_domains");
  if (excludeDomains) options.excludeDomains = excludeDomains;
  return options;
}

function assertSearchOptionsSupported(
  session: WebboxSession,
  providerName: string,
  options: SearchOptions,
): void {
  const features = findProvider(session.catalog, providerName)?.searchFeatures ?? {};
  if (options.recency && !features.recency) {
    throw new Error(`Provider "${providerName}" does not support recency filtering.`);
  }
  if (options.includeDomains?.length && !features.includeDomains) {
    throw new Error(`Provider "${providerName}" does not support include_domains filtering.`);
  }
  if (options.excludeDomains?.length && !features.excludeDomains) {
    throw new Error(`Provider "${providerName}" does not support exclude_domains filtering.`);
  }
}

function normalizeBatchQueries(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("queries must be an array of search queries");
  if (value.length === 0) throw new Error("queries must contain at least one query");
  if (value.length > MAX_BATCH_QUERIES) {
    throw new Error(`queries accepts at most ${MAX_BATCH_QUERIES} queries`);
  }
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error("queries must contain non-empty strings");
    }
  }
  return value as string[];
}

function searchFailureSummary(query: string, attempts: ProviderAttempt[]): string {
  const parts = attempts.map(
    (attempt) =>
      `${attempt.provider} (${attempt.category ?? "unknown"}): ${attempt.error ?? "failed"}`,
  );
  return `All search providers failed for "${query}": ${parts.join("; ")}`;
}

function fallbackNotice(attempts: ProviderAttempt[], backend: string): string {
  const failed = attempts
    .filter((attempt) => attempt.outcome === "failure")
    .map((attempt) => `${attempt.provider} (${attempt.category ?? "failed"})`)
    .join(", ");
  return `**Search fallback:** ${failed} failed; served by ${backend}.\n\n`;
}

function attemptFields(
  attempts: ProviderAttempt[] | undefined,
  fallbackUsed: boolean,
): { attempts?: ProviderAttempt[]; fallbackUsed?: boolean } {
  return attempts ? { attempts, fallbackUsed } : {};
}

function formatQueryOutcome(outcome: BatchSearchOutcome): string {
  if (outcome.status === "error") {
    return `**Search failed for "${outcome.query}":** ${outcome.error}`;
  }
  const notice =
    outcome.fallbackUsed && outcome.attempts
      ? fallbackNotice(outcome.attempts, outcome.backend)
      : "";
  if (outcome.resultCount === 0) return `${notice}No results found for "${outcome.query}".`;
  return notice + formatSearchResultsBody(outcome.query, { results: outcome.results ?? [] });
}

function buildEmptyResultsEnvelope(
  query: string,
  providerName: string,
  attempts: ProviderAttempt[] | undefined,
  fallbackUsed: boolean,
): TextToolResult<SearchDetails> {
  const notice = fallbackUsed && attempts ? fallbackNotice(attempts, providerName) : "";
  return {
    content: [{ type: "text", text: `${notice}No results found for "${query}".` }],
    details: {
      query,
      backend: providerName,
      resultCount: 0,
      ...attemptFields(attempts, fallbackUsed),
    },
  };
}

interface SearchRunSuccess {
  ok: true;
  response: SearchResponse;
  backend: string;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
}

interface SearchRunFailure {
  ok: false;
  error: unknown;
  backend: string;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
}

type SearchRunResult = SearchRunSuccess | SearchRunFailure;

/**
 * Registers `web_search`, bound to the provider the session holds. A session
 * with no search binding — a disabled or invalid slot — registers no tool.
 *
 * The binding is read here, not taken as a parameter: the provider enum below is
 * baked into the registered schema, and the call reads the same field, so schema
 * and call cannot disagree however often a save moves it.
 *
 * @param pi - The host API to register into.
 * @param session - This load's session: the catalog, the chain, the binding.
 */
export function registerWebSearchTool(pi: ExtensionAPI, session: WebboxSession): void {
  const active = session.providers.search;
  if (!active) return;

  const config = readConfig();
  const guidance = config.guidance?.search ?? {};
  const visibleProviders = getVisibleProviderNames(session.catalog, config, active, "search");

  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description:
      guidance.description ??
      "Search the web. Returns titles, URLs and snippets. Use when you need current information not in your training data.",
    promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_SEARCH_SNIPPET,
    promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_SEARCH_GUIDELINES,
    parameters: Type.Object({
      query: Type.Optional(
        Type.String({
          description:
            "What to search for. Natural language works better than keywords. Provide either query or queries.",
        }),
      ),
      queries: Type.Optional(
        Type.Array(Type.String(), {
          description: `Batch of search queries (at most ${MAX_BATCH_QUERIES}). Provide either query or queries.`,
          minItems: 1,
          maxItems: MAX_BATCH_QUERIES,
        }),
      ),
      max_results: Type.Optional(
        Type.Number({
          description: `Maximum number of results per query (${MIN_SEARCH_RESULTS}-${MAX_SEARCH_RESULTS}). Default: ${DEFAULT_SEARCH_RESULTS}.`,
          default: DEFAULT_SEARCH_RESULTS,
          minimum: MIN_SEARCH_RESULTS,
          maximum: MAX_SEARCH_RESULTS,
        }),
      ),
      recency: Type.Optional(
        Type.Unsafe<SearchRecency>({
          type: "string",
          enum: [...RECENCY_VALUES],
          description:
            "Limit results to recent pages. Supported only by providers that declare recency support.",
        }),
      ),
      include_domains: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Keep only results from these domains. Supported only by providers that declare domain filtering.",
          maxItems: MAX_FILTER_DOMAINS,
        }),
      ),
      exclude_domains: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Remove results from these domains. Supported only by providers that declare domain filtering.",
          maxItems: MAX_FILTER_DOMAINS,
        }),
      ),
      ...providerParameter(visibleProviders, "web_search"),
    }),

    async execute(_toolCallId, params, signal, onUpdate, _ctx) {
      const maxResults = clampSearchResultCount(params.max_results);
      const rawQuery = typeof params.query === "string" ? params.query : undefined;
      const queries = normalizeBatchQueries(params.queries);
      if (rawQuery !== undefined && queries !== undefined) {
        throw new Error("Provide either query or queries, not both.");
      }
      if (rawQuery === undefined && queries === undefined) {
        throw new Error("Provide query or queries.");
      }
      const options = normalizeSearchOptions({
        recency: params.recency,
        include_domains: params.include_domains,
        exclude_domains: params.exclude_domains,
      });
      const callConfig = readConfig();
      // The parameter is absent when no provider can search, so the static
      // parameter type cannot promise a string here.
      const override = typeof params.provider === "string" ? params.provider : undefined;
      const primary = instantiateProvider(session.catalog, callConfig, {
        tool: "search",
        bound: session.providers.search?.name,
        override,
      });
      const providerName = primary.providerName;
      const chainNames =
        override !== undefined
          ? [providerName]
          : [providerName, ...providerChainOf(session.providers.search).slice(1)];
      for (const name of chainNames) assertSearchOptionsSupported(session, name, options);
      const hasFallback = chainNames.length > 1;

      const searchOnce = async (query: string): Promise<SearchRunResult> => {
        const attempts: ProviderAttempt[] | undefined = hasFallback ? [] : undefined;
        let fallbackUsed = false;
        for (let index = 0; index < chainNames.length; index++) {
          const name = chainNames[index] as string;
          let provider: SearchProvider;
          if (index === 0) {
            provider = primary.provider;
          } else {
            try {
              provider = instantiateProvider(session.catalog, callConfig, {
                tool: "search",
                override: name,
              }).provider;
            } catch (error) {
              const failure = resolutionError(error);
              attempts?.push({
                provider: name,
                outcome: "failure",
                category: failure.category,
                externalRequest: false,
                error: failure.message,
              });
              return {
                ok: false,
                error: failure,
                backend: name,
                attempts,
                fallbackUsed,
              };
            }
          }
          try {
            const response = await provider.search(query, { maxResults, signal, ...options });
            attempts?.push({ provider: name, outcome: "success", externalRequest: true });
            return { ok: true, response, backend: name, attempts, fallbackUsed };
          } catch (error) {
            if (signal?.aborted) throw error;
            const failure = asFetchError(error, name);
            attempts?.push({
              provider: name,
              outcome: "failure",
              category: failure.category,
              externalRequest: attemptMadeRequest(failure.category),
              error: failure.message,
            });
            if (!hasFallback) {
              return { ok: false, error, backend: name, attempts, fallbackUsed };
            }
            if (!isFallbackEligible(failure.category) || index === chainNames.length - 1) {
              const finalError =
                index > 0
                  ? new FetchError(failure.category, searchFailureSummary(query, attempts ?? []), {
                      cause: failure,
                      provider: failure.provider,
                      status: failure.status,
                    })
                  : failure;
              return { ok: false, error: finalError, backend: name, attempts, fallbackUsed };
            }
            fallbackUsed = true;
          }
        }
        return {
          ok: false,
          error: new FetchError("provider-error", "No search provider succeeded"),
          backend: providerName,
          attempts,
          fallbackUsed,
        };
      };

      if (queries !== undefined) {
        onUpdate?.({
          content: [
            {
              type: "text",
              text: `Searching ${primary.provider.label} for ${queries.length} queries...`,
            },
          ],
          details: { query: queries.join(" | "), backend: providerName, resultCount: 0 },
        });
        const outcomes = await mapWithConcurrency(
          queries,
          BATCH_CONCURRENCY,
          async (query): Promise<BatchSearchOutcome> => {
            const run = await searchOnce(query);
            if (!run.ok) {
              return {
                query,
                status: "error",
                backend: run.backend,
                error: errorMessage(run.error),
                ...attemptFields(run.attempts, run.fallbackUsed),
              };
            }
            const fields = attemptFields(run.attempts, run.fallbackUsed);
            if (run.response.results.length === 0) {
              return {
                query,
                status: "ok",
                backend: run.backend,
                resultCount: 0,
                ...fields,
              };
            }
            return {
              query,
              status: "ok",
              backend: run.backend,
              resultCount: run.response.results.length,
              results: run.response.results,
              ...fields,
            };
          },
          signal,
        );
        const failures = outcomes.filter((outcome) => outcome.status === "error");
        if (failures.length === outcomes.length) {
          throw new Error(
            `All queries failed: ${failures
              .map((failure) => `"${failure.query}": ${(failure as BatchSearchQueryError).error}`)
              .join("; ")}`,
          );
        }
        const resultCount = outcomes.reduce(
          (total, outcome) => total + (outcome.status === "ok" ? outcome.resultCount : 0),
          0,
        );
        return {
          content: [{ type: "text", text: outcomes.map(formatQueryOutcome).join("\n\n---\n\n") }],
          details: {
            batch: true,
            backend: providerName,
            queryCount: queries.length,
            resultCount,
            queries: outcomes,
          } satisfies BatchSearchDetails,
        };
      }

      const query = rawQuery as string;
      onUpdate?.({
        content: [{ type: "text", text: `Searching ${primary.provider.label} for "${query}"...` }],
        details: { query, backend: providerName, resultCount: 0 },
      });

      const run = await searchOnce(query);
      if (!run.ok) throw run.error;
      const fields = attemptFields(run.attempts, run.fallbackUsed);
      if (run.response.results.length === 0) {
        return buildEmptyResultsEnvelope(query, run.backend, run.attempts, run.fallbackUsed);
      }
      const body = formatSearchResultsBody(query, run.response);
      const text =
        run.fallbackUsed && run.attempts ? fallbackNotice(run.attempts, run.backend) + body : body;
      return {
        content: [{ type: "text", text }],
        details: {
          query,
          backend: run.backend,
          resultCount: run.response.results.length,
          results: run.response.results,
          ...fields,
        },
      };
    },

    renderCall(args, theme) {
      const queries = Array.isArray(args.queries) ? args.queries : undefined;
      const subject = queries ? `${queries.length} queries` : `"${args.query}"`;
      return renderCallLine(
        theme,
        "WebSearch",
        subject,
        args.provider ? ` via ${args.provider}` : "",
      );
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Searching...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = result.details as SearchToolDetails | undefined;
      const count = details?.resultCount ?? 0;
      const batchCount = details && "batch" in details ? details.queryCount : undefined;
      // The provider that actually answered: the named per-call provider when
      // the model passed one, otherwise the bound provider.
      let text = withBackend(
        theme,
        theme.fg(
          "success",
          `✓ ${count} result${count !== 1 ? "s" : ""}${
            batchCount !== undefined ? ` across ${batchCount} queries` : ""
          }`,
        ),
        details?.backend,
      );
      if (expanded && details && "batch" in details) {
        for (const outcome of details.queries) {
          text += `\n  ${theme.fg("muted", `• ${outcome.query}`)}`;
          if (outcome.status === "error") text += theme.fg("error", `: ${outcome.error}`);
        }
      } else if (expanded && details && "results" in details && details.results) {
        text += renderSearchResultsPreview(details.results, theme);
      }
      return new Text(text, 0, 0);
    },
  });
}

function renderSearchResultsPreview(results: SearchResult[], theme: Theme): string {
  let text = "";
  // Every result the provider returned, which `max_results` already caps:
  // a title alone cannot tell two same-named pages apart, so each row carries
  // its host too. Nothing here is an omission the model does not already have.
  for (const r of results) {
    const host = hostOf(r.url);
    text += `\n  ${theme.fg("dim", `• ${r.title}`)}`;
    if (host) text += theme.fg("muted", ` · ${host}`);
  }
  return text;
}
