/**
 * `web_search` execution: chain preparation, full-chain preflight, per-query
 * scheduling, and structured run outcomes. Formatting lives in the tool output
 * module.
 */

import { createSearchCallContext } from "#src/catalog/context.ts";
import { findProvider } from "#src/catalog/registry.ts";
import type {
  ProviderCatalog,
  SearchFilterKey,
  SearchFilters,
  SearchResponse,
} from "#src/catalog/types.ts";
import { SEARCH_FILTER_KEYS } from "#src/catalog/types.ts";
import { validateSearchResponse } from "#src/catalog/validate.ts";
import {
  attemptSummary,
  recordAttemptFailure,
  recordAttemptSuccess,
} from "#src/runtime/chain-policy.ts";
import type { PreparedSearchProvider, ProviderCaller } from "#src/runtime/prepare.ts";
import { mapWithConcurrency } from "#src/support/concurrency.ts";
import {
  asFetchError,
  attemptMadeRequest,
  errorMessage,
  FetchError,
  invalidRequestError,
  isFallbackEligible,
  type ProviderAttempt,
  resolutionError,
} from "#src/support/errors.ts";
import { cloneSearchFilters } from "#src/support/search-filters.ts";

import {
  parseSearchRequest,
  type ParsedSearchRequest,
  type SearchExecutionParams,
} from "./request.ts";

const BATCH_CONCURRENCY = 3;

export interface SearchProgressDetails {
  query: string;
  backend: string;
  resultCount: number;
}

export interface SearchProgress {
  text: string;
  details: SearchProgressDetails;
}

export type SearchProgressCallback = (progress: SearchProgress) => void;

export interface SearchQuerySuccess {
  ok: true;
  query: string;
  response: SearchResponse;
  backend: string;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
}

export interface SearchQueryFailure {
  ok: false;
  query: string;
  error: unknown;
  backend: string;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
}

/** One query's structured execution result. */
export type SearchQueryRun = SearchQuerySuccess | SearchQueryFailure;

interface SearchRunBase {
  /** The primary provider name that the call resolved to. */
  providerName: string;
  /** The primary provider's display label. */
  providerLabel: string;
}

/** The structured result of one `web_search` call. */
export type SearchRunOutcome =
  | (SearchRunBase & { kind: "single"; query: SearchQuerySuccess })
  | (SearchRunBase & { kind: "batch"; queries: SearchQueryRun[] });

interface SearchExecutionContext {
  maxResults: number;
  filters: SearchFilters;
  primary: PreparedSearchProvider;
  providerName: string;
  chainNames: string[];
  hasFallback: boolean;
  prepare(name: string): PreparedSearchProvider;
}

const FILTER_FIELD_LABELS: Record<SearchFilterKey, string> = {
  recency: "recency",
  includeDomains: "include_domains",
  excludeDomains: "exclude_domains",
  language: "language",
  region: "region",
};

function preflightSearchFilters(
  catalog: ProviderCatalog,
  providerName: string,
  filters: SearchFilters,
): void {
  const policy = findProvider(catalog, providerName)?.search?.filters;
  const supportedKeys = new Set<SearchFilterKey>(policy?.supportedKeys ?? []);
  for (const key of SEARCH_FILTER_KEYS) {
    if (filters[key] === undefined) continue;
    if (!supportedKeys.has(key)) {
      throw invalidRequestError(
        `Provider "${providerName}" does not support ${FILTER_FIELD_LABELS[key]} filtering.`,
      );
    }
  }
  if (!policy?.validate) return;
  let reason: unknown;
  try {
    reason = policy.validate(cloneSearchFilters(filters));
  } catch (error) {
    throw new TypeError(
      `Provider "${providerName}" filter validation must return a string or undefined, not throw`,
      {
        cause: error,
      },
    );
  }
  if (reason !== undefined && typeof reason !== "string") {
    if (
      typeof reason === "object" &&
      reason !== null &&
      "then" in reason &&
      typeof reason.then === "function"
    ) {
      void Promise.resolve(reason).catch(() => {});
    }
    throw new TypeError(
      `Provider "${providerName}" filter validation must return a string or undefined synchronously`,
    );
  }
  if (reason === undefined) return;
  throw invalidRequestError(`Provider "${providerName}" ${reason}`);
}

function searchFailureSummary(query: string, attempts: ProviderAttempt[]): string {
  return `All search providers failed for "${query}": ${attemptSummary(attempts)}`;
}

function prepareSearchContext(
  caller: ProviderCaller,
  request: ParsedSearchRequest,
): SearchExecutionContext {
  const resolution = caller.resolveSearchChain({ override: request.override });
  const { primary, providerName, chainNames, hasFallback, prepare } = resolution;
  for (const name of chainNames) {
    preflightSearchFilters(caller.catalog, name, request.filters);
  }
  return {
    maxResults: request.maxResults,
    filters: request.filters,
    primary,
    providerName,
    chainNames,
    hasFallback,
    prepare,
  };
}

type AttemptProviderResult =
  | { ok: true; provider: PreparedSearchProvider }
  | { ok: false; failure: FetchError };

function resolveAttemptProvider(
  ctx: SearchExecutionContext,
  name: string,
  index: number,
): AttemptProviderResult {
  if (index === 0) return { ok: true, provider: ctx.primary };
  try {
    return { ok: true, provider: ctx.prepare(name) };
  } catch (error) {
    return { ok: false, failure: resolutionError(error) };
  }
}

interface TerminalSearchFailureOptions {
  ctx: SearchExecutionContext;
  query: string;
  index: number;
  failure: FetchError;
  rawError: unknown;
  attempts: ProviderAttempt[] | undefined;
}

interface TerminalSearchFailure {
  error: unknown;
}

function terminalSearchFailure(
  options: TerminalSearchFailureOptions,
): TerminalSearchFailure | undefined {
  const { ctx, query, index, failure, rawError, attempts } = options;
  if (!ctx.hasFallback) return { error: rawError };
  if (!isFallbackEligible(failure.category) || index === ctx.chainNames.length - 1) {
    const finalError =
      index > 0
        ? new FetchError(failure.category, searchFailureSummary(query, attempts ?? []), {
            cause: failure,
            provider: failure.provider,
            status: failure.status,
          })
        : failure;
    return { error: finalError };
  }
  return undefined;
}

async function runSearchOnce(
  ctx: SearchExecutionContext,
  query: string,
  signal: AbortSignal | undefined,
): Promise<SearchQueryRun> {
  const attempts: ProviderAttempt[] | undefined = ctx.hasFallback ? [] : undefined;
  let fallbackUsed = false;
  for (const [index, name] of ctx.chainNames.entries()) {
    const resolved = resolveAttemptProvider(ctx, name, index);
    if (!resolved.ok) {
      recordAttemptFailure(attempts, name, resolved.failure, false);
      return {
        ok: false,
        query,
        error: resolved.failure,
        backend: name,
        attempts,
        fallbackUsed,
      };
    }
    try {
      const response = validateSearchResponse(
        name,
        await resolved.provider.operation.run(
          query,
          createSearchCallContext({
            maxResults: ctx.maxResults,
            signal,
            filters: ctx.filters,
            creds: resolved.provider.creds,
            runtime: resolved.provider.runtime,
            optionsValues: resolved.provider.options,
          }),
        ),
        ctx.maxResults,
      );
      recordAttemptSuccess(attempts, name);
      return { ok: true, query, response, backend: name, attempts, fallbackUsed };
    } catch (error) {
      if (signal?.aborted) throw error;
      const failure = asFetchError(error, name);
      recordAttemptFailure(attempts, name, failure, attemptMadeRequest(failure.category));
      const terminal = terminalSearchFailure({
        ctx,
        query,
        index,
        failure,
        rawError: error,
        attempts,
      });
      if (terminal) {
        return {
          ok: false,
          query,
          error: terminal.error,
          backend: name,
          attempts,
          fallbackUsed,
        };
      }
      fallbackUsed = true;
    }
  }
  return {
    ok: false,
    query,
    error: new FetchError("provider-error", "No search provider succeeded"),
    backend: ctx.providerName,
    attempts,
    fallbackUsed,
  };
}

/**
 * Runs one parsed search request through the provider chain.
 *
 * @param caller - The load's live provider caller.
 * @param params - Raw tool parameters.
 * @param signal - Cancellation for this call.
 * @param onProgress - Optional progress callback for partial tool output.
 * @returns Structured single-query or batch run outcome.
 */
export async function runSearch(
  caller: ProviderCaller,
  params: SearchExecutionParams,
  signal: AbortSignal | undefined,
  onProgress?: SearchProgressCallback,
): Promise<SearchRunOutcome> {
  const request = parseSearchRequest(params);
  const ctx = prepareSearchContext(caller, request);

  if (request.kind === "batch") {
    onProgress?.({
      text: `Searching ${ctx.primary.definition.label} for ${request.queries.length} queries...`,
      details: {
        query: request.queries.join(" | "),
        backend: ctx.providerName,
        resultCount: 0,
      },
    });
    const queries = await mapWithConcurrency(
      request.queries,
      BATCH_CONCURRENCY,
      (query) => runSearchOnce(ctx, query, signal),
      signal,
    );
    const failures = queries.filter((outcome): outcome is SearchQueryFailure => !outcome.ok);
    if (failures.length === queries.length) {
      throw new Error(
        `All queries failed: ${failures
          .map((failure) => `"${failure.query}": ${errorMessage(failure.error)}`)
          .join("; ")}`,
      );
    }
    return {
      kind: "batch",
      providerName: ctx.providerName,
      providerLabel: ctx.primary.definition.label,
      queries,
    };
  }

  onProgress?.({
    text: `Searching ${ctx.primary.definition.label} for "${request.query}"...`,
    details: { query: request.query, backend: ctx.providerName, resultCount: 0 },
  });
  const run = await runSearchOnce(ctx, request.query, signal);
  if (!run.ok) throw run.error;
  return {
    kind: "single",
    providerName: ctx.providerName,
    providerLabel: ctx.primary.definition.label,
    query: run,
  };
}
