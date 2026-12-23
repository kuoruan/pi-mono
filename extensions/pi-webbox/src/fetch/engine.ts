/**
 * The unified fetch engine: preparation, per-candidate cache lookup, chunked
 * provider calls, URL-keyed outcomes, fallback, attempts, cancellation and
 * result assembly.
 */

import type {
  FetchBatchContext,
  FetchFormat,
  FetchItemOutcome,
  FetchQualityCheck,
} from "#src/catalog/types.ts";
import { validateFetchOutcomes } from "#src/catalog/validate.ts";
import type { UrlInterceptor } from "#src/fetch/interceptors/types.ts";
import {
  attemptSummary,
  fallbackNotice as formatFallbackNotice,
  recordAttemptFailure,
  recordAttemptSuccess,
} from "#src/runtime/chain-policy.ts";
import { mapWithConcurrency } from "#src/support/concurrency.ts";
import {
  asFetchError,
  attemptMadeRequest,
  errorCategory,
  FetchError,
  isFallbackEligible,
  type ProviderAttempt,
  resolutionError,
} from "#src/support/errors.ts";

import { type FetchCache, fetchResponseFromCache } from "./cache.ts";
import { assembleFetchResult, type FetchDetails, type ResolvedFetchState } from "./content.ts";

const FETCH_CONCURRENCY = 4;

export interface FetchChainCandidate {
  name: string;
  maxBatch: number;
  runMany: (
    urls: readonly string[],
    context: FetchBatchContext,
  ) => Promise<readonly FetchItemOutcome[]>;
  /** Optional quality check run only when a fallback chain is configured. */
  quality?: FetchQualityCheck;
}

export interface FetchExecutionOptions {
  format: FetchFormat;
  fresh: boolean;
  signal?: AbortSignal;
  chain: readonly (() => FetchChainCandidate)[];
  interceptors: Iterable<UrlInterceptor>;
  cache?: FetchCache;
}

export interface FetchExecutionItemSuccess {
  ok: true;
  url: string;
  text: string;
  details: FetchDetails;
}

export interface FetchExecutionItemFailure {
  ok: false;
  url: string;
  error: FetchError;
}

export type FetchExecutionItem = FetchExecutionItemSuccess | FetchExecutionItemFailure;

interface ItemState {
  url: string;
  status: "pending" | "resolved" | "failed";
  /** The next provider stage this item attempts while pending. */
  stage: number;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
  resolved?: ResolvedFetchState;
  failure?: FetchError;
}

/** One stage's candidate and shared options while a fetch call is running. */
interface FetchStageContext {
  candidate: FetchChainCandidate;
  stage: number;
  candidateCount: number;
  hasFallback: boolean;
  options: FetchExecutionOptions;
}

function fallbackSummary(url: string, attempts: ProviderAttempt[]): string {
  return `All fetch providers failed for ${url}: ${attemptSummary(attempts)}`;
}

function resolveCandidate(resolve: () => FetchChainCandidate): FetchChainCandidate {
  try {
    const candidate = resolve();
    if (
      !candidate ||
      typeof candidate.runMany !== "function" ||
      !Number.isSafeInteger(candidate.maxBatch) ||
      candidate.maxBatch < 1
    ) {
      throw new Error("Invalid fetch provider candidate");
    }
    return candidate;
  } catch (error) {
    throw resolutionError(error);
  }
}

function abortFailure(signal?: AbortSignal, cause?: unknown): FetchError {
  const reason = cause ?? signal?.reason;
  const error = asFetchError(reason ?? new DOMException("The operation was aborted", "AbortError"));
  return error.category === "cancelled"
    ? error
    : new FetchError("cancelled", error.message, { cause });
}

function isCancellation(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || errorCategory(error) === "cancelled";
}

function recordFailure(
  state: ItemState,
  failure: FetchError,
  context: FetchStageContext,
  madeRequest = attemptMadeRequest(failure.category),
): void {
  const { candidate, stage, candidateCount } = context;
  recordAttemptFailure(state.attempts, candidate.name, failure, madeRequest);
  if (isFallbackEligible(failure.category) && stage < candidateCount - 1) {
    state.fallbackUsed = true;
    state.stage = stage + 1;
    return;
  }
  state.status = "failed";
  if (stage > 0 && state.attempts) {
    state.failure = new FetchError(failure.category, fallbackSummary(state.url, state.attempts), {
      cause: failure,
      provider: failure.provider,
      status: failure.status,
    });
  } else {
    state.failure = failure;
  }
}

function checkQuality(
  candidate: FetchChainCandidate,
  response: Parameters<FetchQualityCheck>[0],
  state: ItemState,
  options: FetchExecutionOptions,
): FetchError | null {
  if (!candidate.quality) return null;
  try {
    const qualityError = candidate.quality(response, {
      url: state.url,
      format: options.format,
    });
    return qualityError ? new FetchError("content-quality", qualityError) : null;
  } catch (error) {
    if (isCancellation(error, options.signal)) {
      throw abortFailure(options.signal, error);
    }
    return asFetchError(error, candidate.name);
  }
}

async function runChunk(chunk: readonly ItemState[], context: FetchStageContext): Promise<void> {
  const { candidate, hasFallback, options } = context;
  const requestedUrls = chunk.map((state) => state.url);
  let raw: unknown;
  try {
    raw = await candidate.runMany(requestedUrls, {
      format: options.format,
      signal: options.signal,
    } satisfies FetchBatchContext);
  } catch (error) {
    if (isCancellation(error, options.signal)) {
      throw abortFailure(options.signal, error);
    }
    const failure = asFetchError(error, candidate.name);
    for (const state of chunk) {
      recordFailure(state, failure, context);
    }
    return;
  }

  let outcomes: Map<string, FetchItemOutcome>;
  try {
    const validated = validateFetchOutcomes(candidate.name, raw);
    const requested = new Set(requestedUrls);
    const byUrl = new Map<string, FetchItemOutcome>();
    for (const outcome of validated) {
      if (!requested.has(outcome.url) || byUrl.has(outcome.url)) {
        throw new Error(`Provider "${candidate.name}" returned malformed fetch outcomes`);
      }
      byUrl.set(outcome.url, outcome);
    }
    if (byUrl.size !== requestedUrls.length) {
      throw new Error(`Provider "${candidate.name}" returned malformed fetch outcomes`);
    }
    outcomes = byUrl;
  } catch (error) {
    const failure = asFetchError(error, candidate.name);
    for (const state of chunk) {
      recordFailure(state, failure, context);
    }
    return;
  }

  for (const state of chunk) {
    const outcome = outcomes.get(state.url);
    if (!outcome) {
      const failure = new FetchError(
        "provider-error",
        `Provider "${candidate.name}" omitted an outcome for ${state.url}`,
      );
      recordFailure(state, failure, context);
      continue;
    }
    if (!outcome.ok) {
      const failure = asFetchError(outcome.error, candidate.name);
      if (isCancellation(failure, options.signal)) {
        throw abortFailure(options.signal, failure);
      }
      recordFailure(state, failure, context);
      continue;
    }
    const response = outcome.response;
    if (hasFallback && candidate.quality) {
      const qualityFailure = checkQuality(candidate, response, state, options);
      if (qualityFailure) {
        recordFailure(state, qualityFailure, context);
        continue;
      }
    }
    recordAttemptSuccess(state.attempts, candidate.name);
    state.status = "resolved";
    state.resolved = {
      response,
      providerName: candidate.name,
      attempts: state.attempts,
      fallbackUsed: state.fallbackUsed,
    };
  }
}

function fetchFallbackNotice(details: FetchDetails): string {
  if (!details.fallbackUsed || !details.attempts) return "";
  return formatFallbackNotice("Fetch", details.attempts, details.backend ?? "fallback provider");
}

/**
 * Executes one fetch call — single URL or batch — through interceptors, the
 * configured provider chain, cache lookup/store and result assembly.
 *
 * @param urls - Non-empty unique requested URLs in first-occurrence order.
 * @param options - Format, cache policy, provider chain and interceptors.
 * @returns One result per input URL in input order.
 */
export async function executeFetch(
  urls: readonly string[],
  options: FetchExecutionOptions,
): Promise<readonly FetchExecutionItem[]> {
  if (urls.length === 0) throw new Error("executeFetch requires at least one URL");
  if (new Set(urls).size !== urls.length) throw new Error("executeFetch requires unique URLs");
  if (options.chain.length === 0) {
    throw new Error("executeFetch requires at least one provider candidate");
  }

  const hasFallback = options.chain.length > 1;
  const states: ItemState[] = urls.map((url) => ({
    url,
    status: "pending",
    stage: 0,
    attempts: hasFallback ? [] : undefined,
    fallbackUsed: false,
  }));
  const interceptors = [...options.interceptors];

  try {
    await mapWithConcurrency(
      states,
      FETCH_CONCURRENCY,
      async (state) => {
        if (options.signal?.aborted) throw abortFailure(options.signal);
        try {
          for (const interceptor of interceptors) {
            const matched = await interceptor.intercept(state.url, {
              format: options.format,
              signal: options.signal,
            });
            if (matched) {
              state.status = "resolved";
              state.resolved = { response: matched, fallbackUsed: false };
              return;
            }
          }
        } catch (error) {
          if (isCancellation(error, options.signal)) throw abortFailure(options.signal, error);
          state.status = "failed";
          state.failure = asFetchError(error);
        }
      },
      options.signal,
    );
  } catch (error) {
    if (isCancellation(error, options.signal)) throw abortFailure(options.signal, error);
    throw error;
  }

  for (const [stage, resolve] of options.chain.entries()) {
    if (options.signal?.aborted) throw abortFailure(options.signal);
    const pending = states.filter((state) => state.status === "pending" && state.stage === stage);
    if (pending.length === 0) continue;

    let candidate: FetchChainCandidate;
    try {
      candidate = resolveCandidate(resolve);
    } catch (error) {
      const failure = asFetchError(error);
      for (const state of pending) {
        state.status = "failed";
        state.failure = failure;
      }
      continue;
    }

    const stageContext: FetchStageContext = {
      candidate,
      stage,
      candidateCount: options.chain.length,
      hasFallback,
      options,
    };
    for (const state of pending) {
      if (options.signal?.aborted) throw abortFailure(options.signal);
      let cacheHit;
      if (options.cache && !options.fresh) {
        try {
          const key = { provider: candidate.name, url: state.url, format: options.format };
          if (options.cache.isCacheable(key)) cacheHit = await options.cache.lookup(key);
        } catch {
          cacheHit = undefined;
        }
      }
      if (options.signal?.aborted) throw abortFailure(options.signal);
      if (cacheHit) {
        const cachedResponse = fetchResponseFromCache(cacheHit);
        if (hasFallback && candidate.quality) {
          const qualityFailure = checkQuality(candidate, cachedResponse, state, options);
          if (qualityFailure) {
            recordFailure(state, qualityFailure, stageContext, false);
            continue;
          }
        }
        recordAttemptSuccess(state.attempts, candidate.name, false);
        state.status = "resolved";
        state.resolved = {
          response: cachedResponse,
          providerName: candidate.name,
          cacheHit,
          attempts: state.attempts,
          fallbackUsed: state.fallbackUsed,
        };
      }
    }

    const remaining = pending.filter(
      (state) => state.status === "pending" && state.stage === stage,
    );
    const chunks: ItemState[][] = [];
    for (let index = 0; index < remaining.length; index += candidate.maxBatch) {
      chunks.push(remaining.slice(index, index + candidate.maxBatch));
    }
    try {
      await mapWithConcurrency(
        chunks,
        FETCH_CONCURRENCY,
        (chunk) => runChunk(chunk, stageContext),
        options.signal,
      );
    } catch (error) {
      if (isCancellation(error, options.signal)) throw abortFailure(options.signal, error);
      throw error;
    }
  }

  const results: FetchExecutionItem[] = [];
  for (const state of states) {
    if (state.status === "pending") {
      state.status = "failed";
      state.failure = new FetchError(
        "provider-error",
        `No fetch provider succeeded for ${state.url}`,
      );
    }
    if (state.status === "failed") {
      results.push({
        ok: false,
        url: state.url,
        error: state.failure ?? new FetchError("provider-error", `Fetch failed for ${state.url}`),
      });
      continue;
    }
    try {
      if (!state.resolved) throw new Error(`No fetch result resolved for ${state.url}`);
      const assembled = await assembleFetchResult(
        state.url,
        options.format,
        options.cache,
        state.resolved,
      );
      results.push({
        ok: true,
        url: state.url,
        text: fetchFallbackNotice(assembled.details) + assembled.text,
        details: assembled.details,
      });
    } catch (error) {
      if (isCancellation(error, options.signal)) throw abortFailure(options.signal, error);
      results.push({
        ok: false,
        url: state.url,
        error: asFetchError(error, state.resolved?.providerName),
      });
    }
  }
  return results;
}
