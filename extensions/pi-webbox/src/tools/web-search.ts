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

import type { SearchResponse, SearchResult } from "#src/catalog/types.ts";
import { readConfig } from "#src/config/config.ts";
import { getVisibleProviderNames, instantiateProvider } from "#src/config/instantiate.ts";
import type { WebboxSession } from "#src/session.ts";
import { hostOf } from "#src/support/url.ts";

import { DEFAULT_WEB_SEARCH_GUIDELINES, DEFAULT_WEB_SEARCH_SNIPPET } from "./defaults.ts";
import { providerParameter } from "./provider-param.ts";
import { renderCallLine, renderErrorLine, renderPartialLine, withBackend } from "./render.ts";
import type { TextToolResult } from "./result.ts";

const MIN_SEARCH_RESULTS = 1;
const MAX_SEARCH_RESULTS = 10;
const DEFAULT_SEARCH_RESULTS = 5;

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
}

function buildEmptyResultsEnvelope(
  query: string,
  providerName: string,
): TextToolResult<SearchDetails> {
  return {
    content: [{ type: "text", text: `No results found for "${query}".` }],
    details: { query, backend: providerName, resultCount: 0 },
  };
}

/**
 * Registers `web_search`, bound to the provider the session holds. A session
 * with no search binding — a disabled or invalid slot — registers no tool.
 *
 * The binding is read here, not taken as a parameter: the provider enum below is
 * baked into the registered schema, and the call reads the same field, so the
 * two cannot disagree however often a save moves it.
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
      query: Type.String({
        description: "What to search for. Natural language works better than keywords.",
      }),
      max_results: Type.Optional(
        Type.Number({
          description: `Maximum number of results to return (${MIN_SEARCH_RESULTS}-${MAX_SEARCH_RESULTS}). Default: ${DEFAULT_SEARCH_RESULTS}.`,
          default: DEFAULT_SEARCH_RESULTS,
          minimum: MIN_SEARCH_RESULTS,
          maximum: MAX_SEARCH_RESULTS,
        }),
      ),
      ...providerParameter(visibleProviders, "web_search"),
    }),

    async execute(_toolCallId, params, signal, onUpdate, _ctx) {
      const maxResults = clampSearchResultCount(params.max_results);
      const callConfig = readConfig();
      // The parameter is absent when no provider can search, so the static
      // parameter type cannot promise a string here.
      const override = typeof params.provider === "string" ? params.provider : undefined;
      const { providerName, provider } = instantiateProvider(session.catalog, callConfig, {
        tool: "search",
        bound: session.providers.search?.name,
        override,
      });

      onUpdate?.({
        content: [{ type: "text", text: `Searching ${provider.label} for "${params.query}"...` }],
        details: { query: params.query, backend: providerName, resultCount: 0 },
      });

      const response = await provider.search(params.query, { maxResults, signal });

      if (response.results.length === 0) {
        return buildEmptyResultsEnvelope(params.query, providerName);
      }

      return {
        content: [{ type: "text", text: formatSearchResultsBody(params.query, response) }],
        details: {
          query: params.query,
          backend: providerName,
          resultCount: response.results.length,
          results: response.results,
        },
      };
    },

    renderCall(args, theme) {
      return renderCallLine(
        theme,
        "WebSearch",
        `"${args.query}"`,
        args.provider ? ` via ${args.provider}` : "",
      );
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Searching...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = result.details as SearchDetails | undefined;
      const count = details?.resultCount ?? 0;
      // The provider that answered, which is only the requested one when the
      // model named it — the result is the first place the real one is known.
      let text = withBackend(
        theme,
        theme.fg("success", `✓ ${count} result${count !== 1 ? "s" : ""}`),
        details?.backend,
      );
      if (expanded && details?.results) {
        text += renderSearchResultsPreview(details.results, theme);
      }
      return new Text(text, 0, 0);
    },
  });
}

function renderSearchResultsPreview(results: SearchResult[], theme: Theme): string {
  let text = "";
  // Every result the provider returned, which `max_results` already caps at ten:
  // a title alone cannot tell two same-named pages apart, so each row carries
  // its host too. Nothing here is an omission the model does not already have.
  for (const r of results) {
    const host = hostOf(r.url);
    text += `\n  ${theme.fg("dim", `• ${r.title}`)}`;
    if (host) text += theme.fg("muted", ` · ${host}`);
  }
  return text;
}
