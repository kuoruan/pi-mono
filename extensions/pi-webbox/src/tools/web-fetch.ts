/**
 * `web_fetch` — the tool registration and its render.
 *
 * Request normalization, execution and envelopes live in `fetch/tool-adapter.ts`;
 * provider-chain dispatch, fallback and result assembly live in `fetch/engine.ts`
 * and `fetch/content.ts`.
 */

import { defineTool, type Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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
import {
  fitMetaParts,
  formatCount,
  outcomeStatus,
  renderCallLine,
  renderErrorItem,
  renderPartialLine,
  requiredMetaText,
  responsiveErrorLine,
  responsiveText,
  shortLine,
  statusIcon,
  statusText,
  type MetaPart,
} from "./render.ts";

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
        urls ? formatCount(urls.length, "URL") : shortLine(String(args.url ?? "")),
        [
          args.format && args.format !== "text" ? ` (${args.format})` : "",
          args.provider ? ` via ${args.provider}` : "",
          args.fresh ? " (fresh)" : "",
        ].join(""),
      );
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Fetching...");
      if (context.isError) return responsiveErrorLine(result, theme);
      const details = isFetchToolDetails(result.details) ? result.details : undefined;
      return responsiveText((width) =>
        isBatchFetchDetails(details)
          ? renderBatchFetchSummary(details, expanded, theme, width)
          : renderSingleFetchSummary(
              isFetchDetails(details) ? details : undefined,
              expanded,
              theme,
              width,
            ),
      );
    },
  });
}

function renderBatchFetchSummary(
  details: BatchFetchDetails,
  expanded: boolean,
  theme: Theme,
  width: number,
): string {
  const total = details.items.length;
  const { successCount, failureCount } = details;
  const status = outcomeStatus(successCount, failureCount);
  const noun = total === 1 ? "URL" : "URLs";
  const label =
    failureCount === 0
      ? `Fetched ${formatCount(total, "URL")}`
      : `Fetched ${successCount}/${total} ${noun} · ${failureCount} failed`;
  const summary = `${statusIcon(theme, status)} ${statusText(theme, status, label)}`;
  if (!expanded) return summary;
  let text = summary;
  for (const item of details.items) {
    text += `\n  ${renderBatchFetchItem(item, theme, width)}`;
  }
  return text;
}

function renderBatchFetchItem(
  item: BatchFetchDetails["items"][number],
  theme: Theme,
  width: number,
): string {
  const url = shortLine(item.url);
  const availableWidth = Math.max(1, width - 2);
  if (!item.ok) {
    return renderErrorItem(theme, url, item.error, { width, truncateSubject: false });
  }
  const parts = fetchMetaParts(item, theme);
  const required = requiredMetaText(parts);
  const title = item.title ? shortLine(item.title) : undefined;
  const prefix = `${statusIcon(theme, "success")} `;
  const availableTitle = Math.max(
    0,
    availableWidth - visibleWidth(prefix) - visibleWidth(required) - visibleWidth(url) - 3,
  );
  const shownTitle =
    title && availableTitle > 0 ? truncateToWidth(title, availableTitle, "…") : undefined;
  const base = `${prefix}${theme.fg("dim", shownTitle ? `${shownTitle} · ${url}` : url)}`;
  return fitMetaParts(base, parts, availableWidth);
}

function renderSingleFetchSummary(
  details: FetchDetails | undefined,
  expanded: boolean,
  theme: Theme,
  width: number,
): string {
  const title = details?.title ? shortLine(details.title) : undefined;
  const parts = details ? fetchMetaParts(details, theme) : [];
  const required = requiredMetaText(parts);
  const prefix = `${statusIcon(theme, "success")} ${statusText(theme, "success", "Fetched")}`;
  const separator = ": ";
  const availableTitle = Math.max(
    1,
    width - visibleWidth(prefix) - visibleWidth(separator) - visibleWidth(required),
  );
  const shownTitle =
    title && width - visibleWidth(prefix) - visibleWidth(separator) - visibleWidth(required) > 0
      ? truncateToWidth(title, availableTitle, "…")
      : undefined;
  const base = `${prefix}${shownTitle ? theme.fg("muted", `${separator}${shownTitle}`) : ""}`;
  let text = fitMetaParts(base, parts, width);
  if (expanded) text += renderFetchedContentPreview(details, theme);
  return text;
}

function fetchMetaParts(details: FetchDetails, theme: Theme): MetaPart[] {
  const parts: MetaPart[] = [];
  if (details.backend) parts.push({ text: theme.fg("muted", details.backend), priority: 4 });
  if (details.fallbackUsed === true)
    parts.push({ text: theme.fg("muted", "fallback"), priority: 3 });
  if (details.cached === true) parts.push({ text: theme.fg("muted", "cached"), priority: 2 });
  if (details.truncation?.truncated) {
    parts.push({ text: theme.fg("warning", "truncated"), required: true, priority: 0 });
  }
  if (details.pageCount !== undefined) {
    parts.push({ text: theme.fg("muted", formatCount(details.pageCount, "page")), priority: 2 });
  }
  if (details.savedPath) parts.push({ text: theme.fg("muted", "binary"), priority: 3 });
  return parts;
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
