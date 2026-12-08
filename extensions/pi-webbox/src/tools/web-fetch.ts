/**
 * `web_fetch` — the tool registration and its render.
 *
 * The order that matters is visible here and only here: the URL is checked
 * statically, then `fetchUrlContent` runs the interceptor → selected provider
 * chain, and the provider is resolved lazily so a credential gap cannot pre-empt
 * an interceptor that would have answered the URL.
 */

import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { readConfig } from "#src/config/config.ts";
import { instantiateProvider } from "#src/config/instantiate.ts";
import { type FetchDetails, fetchUrlContent } from "#src/fetch/content.ts";
import { parseAndAssertHttpUrl } from "#src/fetch/url-guard.ts";
import type { WebboxSession } from "#src/session.ts";

import { DEFAULT_WEB_FETCH_GUIDELINES, DEFAULT_WEB_FETCH_SNIPPET } from "./defaults.ts";
import type { TextToolResult } from "./result.ts";

const FETCH_PREVIEW_LINE_LIMIT = 15;

/**
 * Registers `web_fetch`, bound to the fetch provider the session holds. A
 * session with no fetch binding — a disabled or invalid slot — registers no
 * tool, the same rule `web_search` follows.
 *
 * @param pi - The host API to register into.
 * @param session - This load's session: the catalog, the fetcher, the binding.
 */
export function registerWebFetchTool(pi: ExtensionAPI, session: WebboxSession): void {
  if (!session.providers.fetch) return;

  const guidance = readConfig().guidance?.fetch ?? {};

  pi.registerTool({
    name: "web_fetch",
    label: "Web Fetch",
    description:
      guidance.description ??
      "Fetch the content of a specific URL. Returns the page as readable text by default, as Markdown with format 'markdown', or as the body received with format 'raw'. Supports http and https only. Content is truncated to avoid overwhelming the context window.",
    promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_FETCH_SNIPPET,
    promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_FETCH_GUIDELINES,
    parameters: Type.Object({
      url: Type.String({
        description: "The URL to fetch. Must be http or https.",
      }),
      format: Type.Optional(
        Type.Union([Type.Literal("text"), Type.Literal("markdown"), Type.Literal("raw")], {
          description:
            "How to represent the page: 'text' extracts readable text, 'markdown' converts HTML to Markdown, 'raw' returns the body as received. Default: 'text'.",
        }),
      ),
    }),

    async execute(_toolCallId, params, signal, onUpdate, _ctx) {
      const { url, format = "text" } = params;
      parseAndAssertHttpUrl(url);

      onUpdate?.({
        content: [{ type: "text", text: `Fetching: ${url}...` }],
        details: { url } as FetchDetails,
      });

      // The order (interceptor → the fetch slot's provider), truncation and
      // spilling all live in fetchUrlContent; what stays here is that the
      // provider is resolved only once that chain needs it, so a missing
      // credential is reported by the provider that would use it.
      const { text, details } = await fetchUrlContent(url, {
        format,
        signal,
        provider: () =>
          instantiateProvider(session.catalog, readConfig(), {
            tool: "fetch",
            bound: session.providers.fetch?.name,
            pageFetcher: session.pageFetcher,
          }).provider,
        interceptors: session.interceptors.interceptors,
      });
      return { content: [{ type: "text", text }], details } satisfies TextToolResult<FetchDetails>;
    },

    renderCall(args, theme, _context) {
      let text = theme.fg("toolTitle", theme.bold("WebFetch "));
      text += theme.fg("accent", args.url);
      if (args.format && args.format !== "text") text += theme.fg("muted", ` (${args.format})`);
      return new Text(text, 0, 0);
    },

    renderResult(result, { expanded, isPartial }, theme, _context) {
      if (isPartial) {
        return new Text(theme.fg("warning", "Fetching..."), 0, 0);
      }
      const details = result.details as FetchDetails | undefined;
      let text = theme.fg("success", "✓ Fetched");
      if (details?.title) text += theme.fg("muted", `: ${details.title}`);
      if (details?.truncation?.truncated) text += theme.fg("warning", " (truncated)");
      if (expanded) {
        const content = result.content[0];
        if (content?.type === "text") {
          text += renderFetchedContentPreview(content.text, theme);
        }
      }
      return new Text(text, 0, 0);
    },
  });
}

function renderFetchedContentPreview(content: string, theme: Theme): string {
  const lines = content.split("\n");
  const visible = lines.slice(0, FETCH_PREVIEW_LINE_LIMIT);
  let text = "";
  for (const line of visible) {
    text += `\n  ${theme.fg("dim", line)}`;
  }
  if (lines.length > FETCH_PREVIEW_LINE_LIMIT) {
    text += `\n  ${theme.fg("muted", "... (use read tool to see full content)")}`;
  }
  return text;
}
