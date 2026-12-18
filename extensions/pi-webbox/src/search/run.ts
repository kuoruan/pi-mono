/**
 * `web_search` execution: chain preparation, full-chain preflight, per-query
 * scheduling, and structured run outcomes. Formatting lives in the tool output
 * module.
 */

import { createSearchCallContext } from "#src/catalog/context.ts";
import { findProvider } from "#src/catalog/registry.ts";
import type { ProviderCatalog, SearchOptions, SearchResponse } from "#src/catalog/types.ts";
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

import {
  parseSearchRequest,
  type ParsedSearchRequest,
  type SearchExecutionParams,
} from "./request.ts";

const BATCH_CONCURRENCY = 3;

export interface SearchProgress {
  text: string;
  details: { query: string; backend: string; resultCount: number };
}

export type SearchProgressCallback = (progress: SearchProgress) => void;

interface SearchQuerySuccess {
  ok: true;
  query: string;
  response: SearchResponse;
  backend: string;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
}

interface SearchQueryFailure {
  ok: false;
  query: string;
  error: unknown;
  backend: string;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
}

/** One query's structured execution result. */
export type SearchQueryRun = SearchQuerySuccess | SearchQueryFailure;

/** The structured result of one `web_search` call. */
export interface SearchRunOutcome {
  kind: "single" | "batch";
  /** The primary provider name that the call resolved to. */
  providerName: string;
  /** The primary provider's display label. */
  providerLabel: string;
  /** One entry for a single call, or one per batch query. */
  queries: SearchQueryRun[];
}

interface SearchExecutionContext {
  maxResults: number;
  options: SearchOptions;
  primary: PreparedSearchProvider;
  providerName: string;
  chainNames: string[];
  hasFallback: boolean;
  prepare(name: string): PreparedSearchProvider;
}

function assertSearchOptionsSupported(
  catalog: ProviderCatalog,
  providerName: string,
  options: SearchOptions,
): void {
  const features = findProvider(catalog, providerName)?.search?.features ?? {};
  if (options.recency && !features.recency) {
    throw invalidRequestError(`Provider "${providerName}" does not support recency filtering.`);
  }
  if (options.includeDomains?.length && !features.includeDomains) {
    throw invalidRequestError(
      `Provider "${providerName}" does not support include_domains filtering.`,
    );
  }
  if (options.excludeDomains?.length && !features.excludeDomains) {
    throw invalidRequestError(
      `Provider "${providerName}" does not support exclude_domains filtering.`,
    );
  }
  if (options.language && !features.language) {
    throw invalidRequestError(`Provider "${providerName}" does not support language filtering.`);
  }
  if (options.region && !features.region) {
    throw invalidRequestError(`Provider "${providerName}" does not support region filtering.`);
  }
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
    assertSearchOptionsSupported(caller.catalog, name, request.options);
    findProvider(caller.catalog, name)?.search?.validateOptions?.(request.options);
  }
  return {
    maxResults: request.maxResults,
    options: request.options,
    primary,
    providerName,
    chainNames,
    hasFallback,
    prepare,
  };
}

function resolveAttemptProvider(
  ctx: SearchExecutionContext,
  name: string,
  index: number,
): { ok: true; provider: PreparedSearchProvider } | { ok: false; failure: FetchError } {
  if (index === 0) return { ok: true, provider: ctx.primary };
  try {
    return { ok: true, provider: ctx.prepare(name) };
  } catch (error) {
    return { ok: false, failure: resolutionError(error) };
  }
}

function terminalSearchFailure(options: {
  ctx: SearchExecutionContext;
  query: string;
  index: number;
  failure: FetchError;
  rawError: unknown;
  attempts: ProviderAttempt[] | undefined;
}): { error: unknown } | undefined {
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
            options: ctx.options,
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

  if (request.queries !== undefined) {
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

  if (request.rawQuery === undefined) throw new Error("Provide query or queries.");
  onProgress?.({
    text: `Searching ${ctx.primary.definition.label} for "${request.rawQuery}"...`,
    details: { query: request.rawQuery, backend: ctx.providerName, resultCount: 0 },
  });
  const run = await runSearchOnce(ctx, request.rawQuery, signal);
  if (!run.ok) throw run.error;
  return {
    kind: "single",
    providerName: ctx.providerName,
    providerLabel: ctx.primary.definition.label,
    queries: [run],
  };
}
