/**
 * Shared pieces of the tool rows: call headers and batch previews, status
 * lines, in-flight and failure lines, metadata fitting, and width-aware
 * rendering.
 *
 * Each tool still supplies its own domain labels, metadata and expanded
 * preview — that is where the tools genuinely differ — so nothing here tries
 * to be a generic row builder.
 */

import type { AgentToolResult, Theme } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export type ToolStatus = "success" | "warning" | "error";

const STATUS_SYMBOL: Record<ToolStatus, string> = {
  success: "✓",
  warning: "⚠",
  error: "✗",
};

/** Shared inputs for rendering one collapsed or expanded result summary. */
export interface SummaryRenderContext {
  expanded: boolean;
  theme: Theme;
  width: number;
}

export interface MetaPart {
  text: string;
  /** Required parts are always kept; optional parts are dropped by priority when narrow. */
  required?: boolean;
  /** Lower values survive first when optional metadata is trimmed. */
  priority: number;
}

/**
 * The row's header as a string: a bold title, the call's own subject, then any
 * dim suffix (` via jina`, ` (raw)`).
 *
 * @param theme - The active theme.
 * @param title - The tool's short name in the row, for example `WebFetch`.
 * @param headline - What this call works on, quoted or not as the tool prefers.
 * @param suffix - Dim text appended after the headline; empty strings are dropped.
 * @returns The styled header text.
 */
function callLineText(theme: Theme, title: string, headline: string, ...suffix: string[]): string {
  let text = theme.fg("toolTitle", theme.bold(`${title} `));
  text += theme.fg("accent", headline);
  for (const part of suffix) {
    if (part) text += theme.fg("dim", part);
  }
  return text;
}

export function renderCallLine(
  theme: Theme,
  title: string,
  headline: string,
  ...suffix: string[]
): Text {
  return new Text(callLineText(theme, title, headline, ...suffix), 0, 0);
}

export interface BatchCallLineOptions {
  title: string;
  headline: string;
  /** Preview labels, already domain-formatted (for example hosts or quoted queries). */
  items: readonly string[];
  /** Most preview labels kept before the remainder is summarized as `+N`. */
  maxShown: number;
  suffix?: string;
}

/**
 * A batch call row that appends as many preview labels as fit the width, then
 * drops the preview when even one label does not fit.
 *
 * @param theme - The active theme.
 * @param options - Row labels and preview items.
 * @returns The width-aware call component.
 */
export function renderBatchCallLine(theme: Theme, options: BatchCallLineOptions) {
  const { title, headline, items, maxShown, suffix = "" } = options;
  return responsiveText((width) => {
    const withoutPreview = callLineText(theme, title, headline, suffix);
    const preview = fitPreviewList(items, maxShown, width - visibleWidth(withoutPreview));
    if (!preview) return withoutPreview;
    const base = callLineText(theme, title, headline);
    return `${base}${theme.fg("muted", ` · ${preview}`)}${suffix ? theme.fg("dim", suffix) : ""}`;
  });
}

function fitPreviewList(labels: readonly string[], maxShown: number, width: number): string {
  if (labels.length === 0) return "";
  for (let shown = Math.min(maxShown, labels.length); shown >= 1; shown--) {
    const rest = labels.length - shown;
    const text = labels.slice(0, shown).join(", ") + (rest > 0 ? `, +${rest}` : "");
    if (visibleWidth(` · ${text}`) <= width) return text;
  }
  return "";
}

/**
 * The row while a call is still running.
 *
 * @param theme - The active theme.
 * @param text - What the tool is doing, for example `Fetching...`.
 * @returns The component.
 */
export function renderPartialLine(theme: Theme, text: string): Text {
  return new Text(theme.fg("warning", text), 0, 0);
}

/**
 * The row for a call that failed. Pi hands the failure to the renderer as a
 * result with `isError`, whose text is the message the model sees; the row shows
 * its first line, so a row that went wrong can never read as a success.
 *
 * @param result - The failed result.
 * @param theme - The active theme.
 * @returns The component.
 */
export function renderErrorLine(result: AgentToolResult<unknown>, theme: Theme): Text {
  const block = result.content.find((entry) => entry.type === "text");
  const firstLine = block?.type === "text" ? block.text.trim().split("\n")[0]?.trim() : undefined;
  return new Text(theme.fg("error", `✗ ${firstLine || "Failed"}`), 0, 0);
}

/**
 * Formats a status icon in the color that matches its outcome.
 *
 * @param theme - The active theme.
 * @param status - The outcome to show.
 * @returns The colored status icon.
 */
export function statusIcon(theme: Theme, status: ToolStatus): string {
  return theme.fg(status, STATUS_SYMBOL[status]);
}

/**
 * Colors summary text for its outcome: normal output for success, and the
 * outcome's status color for warnings and errors.
 *
 * @param theme - The active theme.
 * @param status - The outcome to show.
 * @param text - The summary text without the icon.
 * @returns The colored summary text.
 */
function statusText(theme: Theme, status: ToolStatus, text: string): string {
  return theme.fg(status === "success" ? "toolOutput" : status, text);
}

/**
 * Formats one settled row's status icon and summary text.
 *
 * @param theme - The active theme.
 * @param status - The outcome to show.
 * @param text - The summary text without the icon.
 * @returns The colored status line.
 */
export function renderStatusLine(theme: Theme, status: ToolStatus, text: string): string {
  return `${statusIcon(theme, status)} ${statusText(theme, status, text)}`;
}

export interface BatchStatusOptions {
  successCount: number;
  failureCount: number;
  /** Summary shown when every item succeeded. */
  successText: string;
  /** Summary shown before the failure count when only some items succeeded. */
  partialText: string;
}

/**
 * Formats a batch outcome line: success, a warning with the failure count, or
 * an error when nothing succeeded.
 *
 * @param theme - The active theme.
 * @param options - Counts and the tool's domain summaries.
 * @returns The colored batch status line.
 */
export function renderBatchStatusLine(theme: Theme, options: BatchStatusOptions): string {
  const { successCount, failureCount, successText, partialText } = options;
  if (failureCount === 0) return renderStatusLine(theme, "success", successText);
  if (successCount === 0) return renderStatusLine(theme, "error", `${failureCount} failed`);
  const ok = theme.fg("toolOutput", partialText);
  const failed = theme.fg("warning", `${failureCount} failed`);
  return `${statusIcon(theme, "warning")} ${ok} · ${failed}`;
}

/**
 * Formats a count with a singular or plural noun.
 *
 * @param count - The number to show.
 * @param singular - The noun used for one item.
 * @param plural - The noun used for zero or many items; defaults to `singular + "s"`.
 * @returns The formatted count.
 */
export function formatCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Collapses text to a single line so a title, query or URL cannot break a row
 * into several lines before the host wraps it.
 *
 * @param text - The raw text.
 * @returns The collapsed single-line text.
 */
export function collapseToOneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Takes the first non-empty line of an error and collapses its whitespace, so a
 * provider chain does not flood an item row.
 *
 * @param message - The full error message.
 * @returns The short error text, or an empty string when there is none.
 */
function shortError(message: string): string {
  const first = message
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ? collapseToOneLine(first) : "";
}

/**
 * Truncates plain text to a visual width without introducing ANSI resets around
 * the ellipsis. Pi's own `truncateToWidth` closes with a bare reset, which
 * clears the host-injected tool row background on the ellipsis and trailing
 * padding. Callers theme the returned string as a whole.
 *
 * @param text - Plain text without ANSI styling.
 * @param width - Available visual columns.
 * @param ellipsis - Marker appended when clipped.
 * @returns The original text or its clipped prefix plus the marker.
 */
export function truncatePlain(text: string, width: number, ellipsis = "…"): string {
  if (width <= 0) return "";
  if (visibleWidth(text) <= width) return text;
  const markerWidth = visibleWidth(ellipsis);
  if (markerWidth >= width) {
    return markerWidth === width
      ? ellipsis
      : truncateToWidth(ellipsis, width, "").replaceAll("\x1b[0m", "");
  }
  const clipped = truncateToWidth(text, width - markerWidth, "");
  return `${clipped.endsWith("\x1b[0m") ? clipped.slice(0, -4) : clipped}${ellipsis}`;
}

export interface ErrorItemOptions {
  width: number;
  /** Truncate the subject to fit; when false, keep it intact and let the host wrap it. */
  truncateSubject: boolean;
}

/**
 * Renders one failed batch item: the subject and short error on one line when
 * they fit, otherwise the error moves to an indented continuation line.
 *
 * @param theme - The active theme.
 * @param subject - The query or URL, already collapsed to one line.
 * @param message - The full error message.
 * @param options - Render width and whether the subject may be truncated.
 * @returns The item row without the outer two-space indent.
 */
export function renderErrorItem(
  theme: Theme,
  subject: string,
  message: string,
  options: ErrorItemOptions,
): string {
  const { width, truncateSubject } = options;
  const error = shortError(message) || "Failed";
  const contentWidth = Math.max(1, width - 4);
  const full = `${subject} · ${error}`;
  const icon = statusIcon(theme, "error");
  if (visibleWidth(full) <= contentWidth) {
    return `${icon} ${theme.fg("error", full)}`;
  }
  const shownSubject = truncateSubject ? truncatePlain(subject, contentWidth) : subject;
  const shownError = truncatePlain(error, contentWidth);
  return `${icon} ${theme.fg("error", shownSubject)}\n    ${theme.fg("error", shownError)}`;
}

/**
 * Formats the required metadata suffix so callers can reserve its width before
 * truncating a title.
 *
 * @param parts - The row's metadata parts.
 * @returns The required parts joined with the row separator.
 */
export function requiredMetaText(parts: readonly MetaPart[]): string {
  return joinMetaParts("", parts);
}

function joinMetaParts(
  base: string,
  parts: readonly MetaPart[],
  included?: ReadonlySet<number>,
): string {
  let text = base;
  parts.forEach((part, index) => {
    if (part.required === true || included?.has(index)) text += ` · ${part.text}`;
  });
  return text;
}

/**
 * Adds optional metadata while it fits the available width. Higher-priority
 * parts are kept first; the final order stays the order of `parts`.
 *
 * @param base - The required summary text.
 * @param parts - Optional metadata, already styled.
 * @param width - The available width in terminal columns.
 * @returns The summary with the metadata that fits.
 */
export function fitMetaParts(base: string, parts: readonly MetaPart[], width: number): string {
  const included = new Set<number>();
  const optional = parts
    .map((part, index) => ({ index, priority: part.priority, required: part.required === true }))
    .filter((part) => !part.required)
    .toSorted((a, b) => a.priority - b.priority || a.index - b.index);
  for (const { index } of optional) {
    included.add(index);
    if (visibleWidth(joinMetaParts(base, parts, included)) > width) {
      included.delete(index);
    }
  }
  return joinMetaParts(base, parts, included);
}

/**
 * Renders a failed tool row for tools that clip long errors to the available
 * width. Other tools keep `renderErrorLine` unchanged.
 *
 * @param result - The failed result.
 * @param theme - The active theme.
 * @returns A component whose first error line is clipped to the render width.
 */
export function responsiveErrorLine(result: AgentToolResult<unknown>, theme: Theme) {
  return responsiveText((width) => {
    const block = result.content.find((entry) => entry.type === "text");
    const message = (block?.type === "text" ? shortError(block.text) : "") || "Failed";
    const clipped = truncatePlain(message, Math.max(1, width - 2));
    return theme.fg("error", `✗ ${clipped}`);
  });
}

/**
 * Builds a component whose text is assembled for the actual render width. The
 * result is wrapped and padded by Pi's `Text` component.
 *
 * @param build - Builds the full text for a given width.
 * @returns A renderable text component.
 */
export function responsiveText(build: (width: number) => string) {
  let cachedWidth: number | undefined;
  let cachedLines: string[] | undefined;
  return {
    render(width: number): string[] {
      if (cachedLines !== undefined && cachedWidth === width) return cachedLines;
      cachedWidth = width;
      cachedLines = new Text(build(width), 0, 0).render(width);
      return cachedLines;
    },
    invalidate(): void {
      cachedWidth = undefined;
      cachedLines = undefined;
    },
  };
}
