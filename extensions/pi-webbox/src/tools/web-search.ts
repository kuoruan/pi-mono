/**
 * `web_search` — the tool registration, its parameter schema, and its render.
 *
 * The provider enum in the schema is built from the *current* config, which is
 * why `/webbox` re-registers this tool when a save leaves the tool set alone:
 * Pi replaces a re-registered definition, so the model sees the new provider
 * list without a restart. When the save changes the set, a restart is the only
 * way to unregister, and the command says so instead.
 */

import { defineTool, type Theme } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { SearchRecency, SearchResult } from "#src/catalog/types.ts";
import type { ProviderCaller, VisibleProviderNames } from "#src/runtime/prepare.ts";
import {
  DEFAULT_SEARCH_RESULTS,
  MAX_BATCH_QUERIES,
  MAX_FILTER_DOMAINS,
  MAX_SEARCH_RESULTS,
  MIN_SEARCH_RESULTS,
  RECENCY_VALUES,
} from "#src/search/request.ts";
import { runSearch } from "#src/search/run.ts";
import { hostOf } from "#src/support/url.ts";

import { DEFAULT_WEB_SEARCH_GUIDELINES, DEFAULT_WEB_SEARCH_SNIPPET } from "./defaults.ts";
import { providerParameter } from "./provider-param.ts";
import {
  fitMetaParts,
  formatCount,
  renderBatchCallLine,
  renderBatchStatusLine,
  renderCallLine,
  renderErrorItem,
  renderPartialLine,
  renderStatusLine,
  responsiveErrorLine,
  responsiveText,
  collapseToOneLine,
  statusIcon,
  type MetaPart,
  type SummaryRenderContext,
} from "./render.ts";
import {
  buildSearchToolResult,
  isSearchToolDetails,
  type BatchSearchDetails,
  type BatchSearchOutcome,
  type SearchToolDetails,
} from "./web-search-output.ts";

export type {
  BatchSearchDetails,
  BatchSearchOutcome,
  BatchSearchQueryError,
  BatchSearchQueryResult,
  SearchDetails,
  SearchToolDetails,
} from "./web-search-output.ts";

function buildSearchParametersSchema(visibleProviders: VisibleProviderNames) {
  return Type.Object({
    query: Type.Optional(
      Type.String({
        description:
          "What to search for. Natural language queries work better than keywords. Use either query or queries, not both.",
      }),
    ),
    queries: Type.Optional(
      Type.Array(Type.String(), {
        description: `Batch of search queries (at most ${MAX_BATCH_QUERIES}). Use either query or queries, not both.`,
        minItems: 1,
        maxItems: MAX_BATCH_QUERIES,
      }),
    ),
    max_results: Type.Optional(
      Type.Integer({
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
        description: "Limit results to recent pages. Requires a provider that supports recency.",
      }),
    ),
    include_domains: Type.Optional(
      Type.Array(Type.String(), {
        description:
          "Keep only results from these domains. Requires a provider that supports domain filtering.",
        maxItems: MAX_FILTER_DOMAINS,
      }),
    ),
    exclude_domains: Type.Optional(
      Type.Array(Type.String(), {
        description:
          "Remove results from these domains. Requires a provider that supports domain filtering.",
        maxItems: MAX_FILTER_DOMAINS,
      }),
    ),
    language: Type.Optional(
      Type.String({
        description:
          'Language preference for results. Use a two-letter ISO 639-1 code such as "en" or "zh". Requires a provider that supports language selection; providers may apply it as a preference or interface language.',
        pattern: "^[A-Za-z]{2}$",
      }),
    ),
    region: Type.Optional(
      Type.String({
        description:
          'Prefer results from this region. Use a two-letter ISO 3166-1 alpha-2 code such as "us" or "cn". Requires a provider that supports region filtering.',
        pattern: "^[A-Za-z]{2}$",
      }),
    ),
    ...providerParameter(visibleProviders, "web_search"),
  });
}

/**
 * Builds the `web_search` definition bound to the provider the session holds.
 *
 * The provider enum below is baked into the schema, and the call reads the same
 * binding, so schema and call cannot disagree however often a save moves it.
 *
 * @param caller - The load's live provider caller.
 * @returns The `web_search` tool definition.
 */
export function createWebSearchTool(caller: ProviderCaller) {
  const active = caller.bound("search");
  if (!active) throw new Error("web_search requires a search provider binding.");
  const config = caller.readConfig();
  const guidance = config.guidance?.search ?? {};
  const visibleProviders = caller.visibleProviders("search", active, config);

  return defineTool({
    name: "web_search",
    label: "Web Search",
    description:
      guidance.description ??
      "Search the web for current information beyond your training data. Returns titles, URLs, and snippets.",
    promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_SEARCH_SNIPPET,
    promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_SEARCH_GUIDELINES,
    parameters: buildSearchParametersSchema(visibleProviders),

    async execute(_toolCallId, params, signal, onUpdate) {
      const outcome = await runSearch(caller, params, signal, (progress) => {
        onUpdate?.({
          content: [{ type: "text", text: progress.text }],
          details: progress.details,
        });
      });
      return buildSearchToolResult(outcome);
    },

    renderCall(args, theme) {
      const queries = Array.isArray(args.queries) ? args.queries : undefined;
      const suffix = args.provider ? ` via ${args.provider}` : "";
      if (!queries) {
        const subject = `"${collapseToOneLine(typeof args.query === "string" ? args.query : "")}"`;
        return renderCallLine(theme, "WebSearch", subject, suffix);
      }
      const labels = queries.flatMap((query) =>
        typeof query === "string" ? [`"${collapseToOneLine(query)}"`] : [],
      );
      return renderBatchCallLine(theme, {
        title: "WebSearch",
        headline: formatCount(queries.length, "query", "queries"),
        items: labels,
        maxShown: 2,
        suffix,
      });
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Searching...");
      if (context.isError) return responsiveErrorLine(result, theme);
      const details = isSearchToolDetails(result.details) ? result.details : undefined;
      return responsiveText((width) => {
        const renderContext: SummaryRenderContext = { expanded, theme, width };
        return renderSearchSummary(details, renderContext);
      });
    },
  });
}

function searchMetaParts(
  theme: Theme,
  backend: string | undefined,
  fallbackUsed?: boolean,
): MetaPart[] {
  const parts: MetaPart[] = [];
  if (backend) parts.push({ text: theme.fg("muted", backend), priority: 2 });
  if (fallbackUsed === true) parts.push({ text: theme.fg("muted", "fallback"), priority: 1 });
  return parts;
}

function renderSearchSummary(
  details: SearchToolDetails | undefined,
  context: SummaryRenderContext,
): string {
  if (details && "batch" in details) return renderBatchSearchSummary(details, context);
  const { expanded, theme, width } = context;
  const count = details?.resultCount ?? 0;
  const base = renderStatusLine(theme, "success", formatCount(count, "result"));
  const summary = fitMetaParts(
    base,
    searchMetaParts(theme, details?.backend, details?.fallbackUsed),
    width,
  );
  return expanded ? summary + renderSearchResultsPreview(details?.results ?? [], theme) : summary;
}

function renderBatchSearchSummary(
  details: BatchSearchDetails,
  context: SummaryRenderContext,
): string {
  const { expanded, theme, width } = context;
  const successCount = details.queries.filter((outcome) => outcome.status === "ok").length;
  const failureCount = details.queryCount - successCount;
  const noun = details.queryCount === 1 ? "query" : "queries";
  const base = renderBatchStatusLine(theme, {
    successCount,
    failureCount,
    successText: formatCount(details.resultCount, "result"),
    partialText: `${successCount}/${details.queryCount} ${noun} · ${formatCount(
      details.resultCount,
      "result",
    )}`,
  });
  const summary = fitMetaParts(base, searchMetaParts(theme, details.backend), width);
  return expanded ? summary + renderBatchOutcomes(details.queries, theme, width) : summary;
}

function renderBatchOutcomes(queries: BatchSearchOutcome[], theme: Theme, width: number): string {
  let text = "";
  for (const outcome of queries) {
    const query = collapseToOneLine(outcome.query);
    if (outcome.status === "error") {
      const item = renderErrorItem(theme, query, outcome.error, { width, truncateSubject: true });
      text += `\n  ${item}`;
      continue;
    }
    const base = `${statusIcon(theme, "success")} ${theme.fg(
      "dim",
      `${query} · ${formatCount(outcome.resultCount, "result")}`,
    )}`;
    const parts = searchMetaParts(theme, outcome.backend, outcome.fallbackUsed);
    text += `\n  ${fitMetaParts(base, parts, Math.max(1, width - 2))}`;
  }
  return text;
}

function renderSearchResultsPreview(results: SearchResult[], theme: Theme): string {
  let text = "";
  // Every result the provider returned, which `max_results` already caps:
  // a title alone cannot tell two same-named pages apart, so each row carries
  // its host too. Nothing here is an omission the model does not already have.
  for (const r of results) {
    const host = hostOf(r.url);
    text += `\n  ${theme.fg("dim", `• ${collapseToOneLine(r.title)}`)}`;
    if (host) text += theme.fg("muted", ` · ${host}`);
  }
  return text;
}
