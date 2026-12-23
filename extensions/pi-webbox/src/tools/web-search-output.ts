/**
 * `web_search` model-facing output: detail types, guards and text envelopes for
 * structured search run outcomes.
 */

import type { SearchResult } from "#src/catalog/types.ts";
import { fallbackNotice } from "#src/runtime/chain-policy.ts";
import type { SearchQueryRun, SearchQuerySuccess, SearchRunOutcome } from "#src/search/run.ts";
import { errorMessage, type ProviderAttempt } from "#src/support/errors.ts";
import type { TextToolResult } from "#src/support/result.ts";
import { isRecord } from "#src/support/values.ts";

interface SearchResultFields {
  backend: string;
  resultCount: number;
  results?: SearchResult[];
  attempts?: ProviderAttempt[];
  fallbackUsed?: boolean;
}

/** What `web_search` reports in `details`; the renderer reads it. */
export interface SearchDetails extends SearchResultFields {
  query: string;
}

export interface BatchSearchQueryResult extends SearchResultFields {
  query: string;
  status: "ok";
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

type AttemptFields = Pick<SearchResultFields, "attempts" | "fallbackUsed">;

function attemptFields(
  attempts: ProviderAttempt[] | undefined,
  fallbackUsed: boolean,
): AttemptFields {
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
  return { query: outcome.query, status: "ok", ...successFields(outcome) };
}

function successFields(run: SearchQuerySuccess): SearchResultFields {
  const results = run.response.results;
  return {
    backend: run.backend,
    resultCount: results.length,
    ...(results.length > 0 ? { results } : {}),
    ...attemptFields(run.attempts, run.fallbackUsed),
  };
}

function formatSuccessText(details: SearchDetails): string {
  const results = details.results ?? [];
  const notice =
    details.fallbackUsed && details.attempts
      ? fallbackNotice("Search", details.attempts, details.backend)
      : "";
  if (results.length === 0) return `${notice}No results found for "${details.query}".`;
  return notice + formatSearchResultsBody(details.query, results);
}

function formatBatchOutcomeText(outcome: BatchSearchOutcome): string {
  if (outcome.status === "error") {
    return `**Search failed for "${outcome.query}":** ${outcome.error}`;
  }
  return formatSuccessText(outcome);
}

function singleDetails(run: SearchQuerySuccess): SearchDetails {
  return { query: run.query, ...successFields(run) };
}

function formatSingleSearchOutcome(
  outcome: Extract<SearchRunOutcome, { kind: "single" }>,
): TextToolResult<SearchDetails> {
  const details = singleDetails(outcome.query);
  return {
    content: [{ type: "text", text: formatSuccessText(details) }],
    details,
  };
}

function formatBatchSearchOutcome(
  outcome: Extract<SearchRunOutcome, { kind: "batch" }>,
): TextToolResult<BatchSearchDetails> {
  const queries = outcome.queries.map(buildBatchOutcome);
  const resultCount = queries.reduce(
    (total, query) => total + (query.status === "ok" ? query.resultCount : 0),
    0,
  );
  const backends = new Set(outcome.queries.flatMap((query) => (query.ok ? [query.backend] : [])));
  const backend = backends.size === 1 ? [...backends][0] : undefined;
  return {
    content: [{ type: "text", text: queries.map(formatBatchOutcomeText).join("\n\n---\n\n") }],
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
export function buildSearchToolResult(
  outcome: SearchRunOutcome,
): TextToolResult<SearchToolDetails> {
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
function isSearchDetails(value: unknown): value is SearchDetails {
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
