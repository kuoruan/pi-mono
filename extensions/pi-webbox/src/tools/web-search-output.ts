/**
 * `web_search` model-facing output: detail types, guards and text envelopes for
 * structured search run outcomes.
 */

import type { SearchResult } from "#src/catalog/types.ts";
import { fallbackNotice } from "#src/runtime/chain-policy.ts";
import type { SearchQueryRun, SearchRunOutcome } from "#src/search/run.ts";
import { errorMessage, type ProviderAttempt } from "#src/support/errors.ts";
import type { TextToolResult } from "#src/support/result.ts";
import { isRecord } from "#src/support/values.ts";

/** What `web_search` reports in `details`; the renderer reads it. */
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
  /** Present only when every successful query used the same provider. */
  backend?: string;
  queryCount: number;
  resultCount: number;
  queries: BatchSearchOutcome[];
}

export type SearchToolDetails = SearchDetails | BatchSearchDetails;

function formatSearchResultsBody(query: string, results: readonly SearchResult[]): string {
  let text = `**Search results for "${query}":**\n\n`;
  results.forEach((result, index) => {
    text += `${index + 1}. **${result.title}**\n   ${result.url}\n   ${result.snippet}\n\n`;
  });
  return text.trimEnd();
}

function attemptFields(
  attempts: ProviderAttempt[] | undefined,
  fallbackUsed: boolean,
): { attempts?: ProviderAttempt[]; fallbackUsed?: boolean } {
  return attempts ? { attempts, fallbackUsed } : {};
}

function buildBatchOutcome(outcome: SearchQueryRun): BatchSearchOutcome {
  if (!outcome.ok) {
    return {
      query: outcome.query,
      status: "error",
      backend: outcome.backend,
      error: errorMessage(outcome.error),
      ...attemptFields(outcome.attempts, outcome.fallbackUsed),
    };
  }
  const fields = attemptFields(outcome.attempts, outcome.fallbackUsed);
  if (outcome.response.results.length === 0) {
    return {
      query: outcome.query,
      status: "ok",
      backend: outcome.backend,
      resultCount: 0,
      ...fields,
    };
  }
  return {
    query: outcome.query,
    status: "ok",
    backend: outcome.backend,
    resultCount: outcome.response.results.length,
    results: outcome.response.results,
    ...fields,
  };
}

function formatQueryOutcome(outcome: BatchSearchOutcome): string {
  if (outcome.status === "error") {
    return `**Search failed for "${outcome.query}":** ${outcome.error}`;
  }
  const notice =
    outcome.fallbackUsed && outcome.attempts
      ? fallbackNotice("Search", outcome.attempts, outcome.backend)
      : "";
  if (outcome.resultCount === 0) return `${notice}No results found for "${outcome.query}".`;
  return notice + formatSearchResultsBody(outcome.query, outcome.results ?? []);
}

function buildEmptyResultsEnvelope(
  query: string,
  backend: string,
  attempts: ProviderAttempt[] | undefined,
  fallbackUsed: boolean,
): TextToolResult<SearchDetails> {
  const notice = fallbackUsed && attempts ? fallbackNotice("Search", attempts, backend) : "";
  return {
    content: [{ type: "text", text: `${notice}No results found for "${query}".` }],
    details: {
      query,
      backend,
      resultCount: 0,
      ...attemptFields(attempts, fallbackUsed),
    },
  };
}

function formatSingleSearchOutcome(outcome: SearchRunOutcome): TextToolResult<SearchDetails> {
  const run = outcome.queries[0];
  if (!run) throw new Error("No search result returned.");
  if (!run.ok) throw run.error;
  const fields = attemptFields(run.attempts, run.fallbackUsed);
  if (run.response.results.length === 0) {
    return buildEmptyResultsEnvelope(run.query, run.backend, run.attempts, run.fallbackUsed);
  }
  const body = formatSearchResultsBody(run.query, run.response.results);
  const text =
    run.fallbackUsed && run.attempts
      ? fallbackNotice("Search", run.attempts, run.backend) + body
      : body;
  return {
    content: [{ type: "text", text }],
    details: {
      query: run.query,
      backend: run.backend,
      resultCount: run.response.results.length,
      results: run.response.results,
      ...fields,
    },
  };
}

function formatBatchSearchOutcome(outcome: SearchRunOutcome): TextToolResult<BatchSearchDetails> {
  const queries = outcome.queries.map(buildBatchOutcome);
  const resultCount = queries.reduce(
    (total, query) => total + (query.status === "ok" ? query.resultCount : 0),
    0,
  );
  const backends = new Set(outcome.queries.flatMap((query) => (query.ok ? [query.backend] : [])));
  const backend = backends.size === 1 ? [...backends][0] : undefined;
  return {
    content: [{ type: "text", text: queries.map(formatQueryOutcome).join("\n\n---\n\n") }],
    details: {
      batch: true,
      ...(backend ? { backend } : {}),
      queryCount: outcome.queries.length,
      resultCount,
      queries,
    } satisfies BatchSearchDetails,
  };
}

/**
 * Renders a structured search run outcome as the tool's model-facing text and
 * details.
 *
 * @param outcome - The run outcome from `runSearch`.
 * @returns The tool result envelope.
 */
export function formatSearchOutcome(outcome: SearchRunOutcome): TextToolResult<SearchToolDetails> {
  return outcome.kind === "batch"
    ? formatBatchSearchOutcome(outcome)
    : formatSingleSearchOutcome(outcome);
}

/**
 * Whether details are the batch-search envelope.
 *
 * @param value - Candidate details from a tool result.
 * @returns Whether it is batch-search details.
 */
export function isBatchSearchDetails(value: unknown): value is BatchSearchDetails {
  return isRecord(value) && value.batch === true && Array.isArray(value.queries);
}

/**
 * Whether details are the single-query envelope.
 *
 * @param value - Candidate details from a tool result.
 * @returns Whether it is single-query search details.
 */
export function isSearchDetails(value: unknown): value is SearchDetails {
  return isRecord(value) && !isBatchSearchDetails(value) && typeof value.resultCount === "number";
}

/**
 * Whether details are either search envelope.
 *
 * @param value - Candidate details from a tool result.
 * @returns Whether it is a search details envelope.
 */
export function isSearchToolDetails(value: unknown): value is SearchToolDetails {
  return isBatchSearchDetails(value) || isSearchDetails(value);
}
