/**
 * `web_fetch` — the tool registration and its render.
 *
 * Request normalization, execution and envelopes live in `fetch/tool-adapter.ts`;
 * provider-chain dispatch, fallback and result assembly live in `fetch/engine.ts`
 * and `fetch/content.ts`.
 */

import { defineTool, type Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import type { FetchDetails } from "#src/fetch/content.ts";
import {
  MAX_BATCH_URLS,
  executeFetchTool,
  isBatchFetchDetails,
  isFetchDetails,
  isFetchToolDetails,
  type BatchFetchDetails,
} from "#src/fetch/tool-adapter.ts";
import type { ProviderCaller } from "#src/runtime/prepare.ts";

import { DEFAULT_WEB_FETCH_GUIDELINES, DEFAULT_WEB_FETCH_SNIPPET } from "./defaults.ts";
import { providerParameter } from "./provider-param.ts";
import { renderCallLine, renderErrorLine, renderPartialLine, withBackend } from "./render.ts";

export type {
  BatchFetchDetails,
  FetchItemDetails,
  FetchItemFailure,
  FetchItemSuccess,
  FetchToolDetails,
} from "#src/fetch/tool-adapter.ts";

/**
 * Builds the `web_fetch` definition bound to the fetch provider the session
 * holds.
 *
 * @param caller - The load's live provider caller.
 * @returns The `web_fetch` tool definition.
 */
export function createWebFetchTool(caller: ProviderCaller) {
  const active = caller.bound("fetch");
  if (!active) throw new Error("web_fetch requires a fetch provider binding.");
  const config = caller.readConfig();
  const guidance = config.guidance?.fetch ?? {};
  const visibleProviders = caller.visibleProviders("fetch", active, config);

  return defineTool({
    name: "web_fetch",
    label: "Web Fetch",
    description:
      guidance.description ??
      "Fetch one URL or a batch of URLs. Returns readable text by default, Markdown with format 'markdown', or the raw body with format 'raw'. PDFs are extracted as text; recognized binary responses are saved to a local temp file whose path is returned. Only http and https URLs are accepted; long content is truncated.",
    promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_FETCH_SNIPPET,
    promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_FETCH_GUIDELINES,
    parameters: Type.Object({
      url: Type.Optional(
        Type.String({
          description:
            "The URL to fetch. Must use http or https. Use either url or urls, not both.",
        }),
      ),
      urls: Type.Optional(
        Type.Array(Type.String(), {
          description: `Batch of URLs to fetch (at most ${MAX_BATCH_URLS}). Use either url or urls, not both.`,
          minItems: 1,
          maxItems: MAX_BATCH_URLS,
        }),
      ),
      // A plain string enum for the same reason the `provider` parameter is one:
      // every provider accepts it.
      format: Type.Optional(
        Type.Unsafe<"text" | "markdown" | "raw">({
          type: "string",
          enum: ["text", "markdown", "raw"],
          description:
            "How to return the page: 'text' extracts readable text, 'markdown' converts HTML to Markdown, 'raw' returns the body as received. Default: 'text'.",
        }),
      ),
      fresh: Type.Optional(
        Type.Boolean({
          description:
            "Fetch again even if the result is cached. Ignored when content caching is disabled.",
        }),
      ),
      ...providerParameter(visibleProviders, "web_fetch"),
    }),

    async execute(_toolCallId, params, signal, onUpdate, _ctx) {
      return executeFetchTool(caller, params, signal, onUpdate);
    },

    renderCall(args, theme) {
      const urls = Array.isArray(args.urls) ? args.urls : undefined;
      return renderCallLine(
        theme,
        "WebFetch",
        urls ? `${urls.length} URLs` : String(args.url ?? ""),
        [
          args.format && args.format !== "text" ? ` (${args.format})` : "",
          args.provider ? ` via ${args.provider}` : "",
          args.fresh ? " (fresh)" : "",
        ].join(""),
      );
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Fetching...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = isFetchToolDetails(result.details) ? result.details : undefined;
      const text = isBatchFetchDetails(details)
        ? renderBatchFetchSummary(details, expanded, theme)
        : renderSingleFetchSummary(isFetchDetails(details) ? details : undefined, expanded, theme);
      return new Text(text, 0, 0);
    },
  });
}

function renderBatchFetchSummary(
  details: BatchFetchDetails,
  expanded: boolean,
  theme: Theme,
): string {
  let text = theme.fg("success", `✓ Fetched ${details.successCount}/${details.items.length} URLs`);
  if (details.failureCount > 0) text += theme.fg("warning", ` (${details.failureCount} failed)`);
  if (!expanded) return text;
  for (const item of details.items) {
    text += item.ok
      ? `\n  ${theme.fg("dim", `• ${item.url}`)}`
      : `\n  ${theme.fg("error", `• ${item.url}: ${item.error}`)}`;
  }
  return text;
}

function renderSingleFetchSummary(
  details: FetchDetails | undefined,
  expanded: boolean,
  theme: Theme,
): string {
  // The provider that actually ran: the named per-call provider when the
  // call passed one, otherwise the bound provider; absent when an
  // interceptor answered.
  let text = withBackend(theme, theme.fg("success", "✓ Fetched"), details?.backend);
  if (details?.title) text += theme.fg("muted", `: ${details.title}`);
  if (details?.truncation?.truncated) text += theme.fg("warning", " (truncated)");
  if (expanded) text += renderFetchedContentPreview(details, theme);
  return text;
}

function renderFetchedContentPreview(details: FetchDetails | undefined, theme: Theme): string {
  const preview = details?.preview;
  if (!preview) return "";

  let text = "";
  for (const line of preview.lines) {
    text += `\n  ${theme.fg("dim", line)}`;
  }
  // Different omissions, and each says what happened: the response was cut
  // short (a file holds the rest), or only the preview is short (the model
  // already has everything, so pointing at a file would lie).
  if (details?.fullOutputPath) {
    text += `\n  ${theme.fg("warning", `Full content: ${details.fullOutputPath}`)}`;
  } else if (preview.omittedLines > 0) {
    text += `\n  ${theme.fg("muted", `... ${preview.omittedLines} more lines (preview only)`)}`;
  }
  return text;
}
