/**
 * `web_search` request parsing and validation: pure parameter normalization
 * before provider selection or network work.
 */

import type { SearchFilters, SearchRecency } from "#src/catalog/types.ts";

export interface SearchExecutionParams {
  query?: unknown;
  queries?: unknown;
  max_results?: unknown;
  recency?: unknown;
  include_domains?: unknown;
  exclude_domains?: unknown;
  language?: unknown;
  region?: unknown;
  provider?: unknown;
}

export const MIN_SEARCH_RESULTS = 1;
export const MAX_SEARCH_RESULTS = 10;
export const DEFAULT_SEARCH_RESULTS = 5;
export const MAX_BATCH_QUERIES = 5;
export const MAX_FILTER_DOMAINS = 10;
export const RECENCY_VALUES: readonly SearchRecency[] = ["day", "week", "month", "year"];

const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const TWO_LETTER_CODE_PATTERN = /^[a-z]{2}$/i;

function clampSearchResultCount(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return DEFAULT_SEARCH_RESULTS;
  return Math.min(Math.max(Math.floor(requested), MIN_SEARCH_RESULTS), MAX_SEARCH_RESULTS);
}

function isSearchRecency(value: unknown): value is SearchRecency {
  return typeof value === "string" && RECENCY_VALUES.some((recency) => recency === value);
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

function normalizeLanguage(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !TWO_LETTER_CODE_PATTERN.test(value.trim())) {
    throw new Error(
      `Invalid language: ${String(value)}. Use a two-letter ISO 639-1 code such as "en" or "zh".`,
    );
  }
  return value.trim().toLowerCase();
}

function normalizeRegion(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !TWO_LETTER_CODE_PATTERN.test(value.trim())) {
    throw new Error(
      `Invalid region: ${String(value)}. Use a two-letter ISO 3166-1 code such as "us" or "cn".`,
    );
  }
  return value.trim().toUpperCase();
}

interface SearchFilterInput {
  recency?: unknown;
  include_domains?: unknown;
  exclude_domains?: unknown;
  language?: unknown;
  region?: unknown;
}

function normalizeSearchFilters(params: SearchFilterInput): SearchFilters {
  let recency: SearchRecency | undefined;
  if (params.recency !== undefined) {
    if (!isSearchRecency(params.recency)) {
      throw new Error(`recency must be one of: ${RECENCY_VALUES.join(", ")}`);
    }
    recency = params.recency;
  }
  const includeDomains = normalizeFilterDomains(params.include_domains, "include_domains");
  const excludeDomains = normalizeFilterDomains(params.exclude_domains, "exclude_domains");
  const language = normalizeLanguage(params.language);
  const region = normalizeRegion(params.region);
  return {
    ...(recency !== undefined ? { recency } : {}),
    ...(includeDomains !== undefined ? { includeDomains } : {}),
    ...(excludeDomains !== undefined ? { excludeDomains } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(region !== undefined ? { region } : {}),
  };
}

function normalizeBatchQueries(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("queries must be an array of search queries");
  if (value.length === 0) throw new Error("queries must contain at least one query");
  if (value.length > MAX_BATCH_QUERIES) {
    throw new Error(`queries accepts at most ${MAX_BATCH_QUERIES} queries`);
  }
  const queries: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error("queries must contain non-empty strings");
    }
    queries.push(entry.trim());
  }
  return queries;
}

interface ParsedSearchBase {
  maxResults: number;
  filters: SearchFilters;
  override: string | undefined;
}

/** A validated single-query `web_search` request ready for chain preparation. */
export interface ParsedSingleSearchRequest extends ParsedSearchBase {
  kind: "single";
  query: string;
}

/** A validated batch `web_search` request ready for chain preparation. */
export interface ParsedBatchSearchRequest extends ParsedSearchBase {
  kind: "batch";
  queries: string[];
}

/** A validated `web_search` request ready for chain preparation. */
export type ParsedSearchRequest = ParsedSingleSearchRequest | ParsedBatchSearchRequest;

/**
 * Parses and validates request parameters, normalizing batch queries before
 * checking `query`/`queries` exclusivity.
 *
 * @param params - Raw tool parameters.
 * @returns The normalized request.
 */
export function parseSearchRequest(params: SearchExecutionParams): ParsedSearchRequest {
  const maxResults = clampSearchResultCount(
    typeof params.max_results === "number" ? params.max_results : undefined,
  );
  const rawQuery = typeof params.query === "string" ? params.query.trim() : undefined;
  const queries = normalizeBatchQueries(params.queries);
  if (rawQuery !== undefined && queries !== undefined) {
    throw new Error("Provide either query or queries, not both.");
  }
  if (rawQuery === undefined && queries === undefined) {
    throw new Error("Provide query or queries.");
  }
  if (rawQuery === "") {
    throw new Error("query must not be empty.");
  }
  const filters = normalizeSearchFilters({
    recency: params.recency,
    include_domains: params.include_domains,
    exclude_domains: params.exclude_domains,
    language: params.language,
    region: params.region,
  });
  // The parameter is absent when no provider can search, so the static
  // parameter type cannot promise a string here.
  const override = typeof params.provider === "string" ? params.provider : undefined;
  const base = { maxResults, filters, override };
  if (queries !== undefined) return { ...base, kind: "batch", queries };
  if (rawQuery === undefined) throw new Error("Provide query or queries.");
  return { ...base, kind: "single", query: rawQuery };
}
