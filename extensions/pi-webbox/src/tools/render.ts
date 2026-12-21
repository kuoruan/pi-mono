/**
 * Shared pieces of the tool rows: call headers, in-flight and failure lines,
 * status formatting, metadata fitting, and width-aware rendering.
 *
 * Each tool keeps its own success line and its own expanded preview — that is
 * where the tools genuinely differ — so nothing here tries to be a generic row
 * builder.
 */

import type { AgentToolResult, Theme } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export type ToolStatus = "success" | "warning" | "error";

const STATUS_SYMBOL: Record<ToolStatus, string> = {
  success: "✓",
  warning: "⚠",
  error: "✗",
};

export interface MetaPart {
  text: string;
  /** Required parts are always kept; optional parts are dropped by priority when narrow. */
  required?: boolean;
  /** Lower values survive first when optional metadata is trimmed. */
  priority: number;
}

/**
 * The row's header: a bold title, the call's own subject, then any dim suffix
 * (` via jina`, ` (raw)`).
 *
 * @param theme - The active theme.
 * @param title - The tool's short name in the row, for example `WebFetch`.
 * @param headline - What this call works on, quoted or not as the tool prefers.
 * @param suffix - Dim text appended after the headline; empty strings are dropped.
 * @returns The header component.
 */
export function renderCallLine(
  theme: Theme,
  title: string,
  headline: string,
  ...suffix: string[]
): Text {
  let text = theme.fg("toolTitle", theme.bold(`${title} `));
  text += theme.fg("accent", headline);
  for (const part of suffix) {
    if (part) text += theme.fg("dim", part);
  }
  return new Text(text, 0, 0);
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
 * Appends the provider that ran, the way every settled row reports it.
 *
 * @param theme - The active theme.
 * @param text - The success line so far.
 * @param backend - The `details.backend` provider name, when one ran.
 * @returns The line, with the provider name in the muted color when there is one.
 */
export function withBackend(theme: Theme, text: string, backend: string | undefined): string {
  return backend ? text + theme.fg("muted", ` · ${backend}`) : text;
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
 * Colors summary text with the status's theme color.
 *
 * @param theme - The active theme.
 * @param status - The outcome to show.
 * @param text - The summary text without the icon.
 * @returns The colored summary text.
 */
export function statusText(theme: Theme, status: ToolStatus, text: string): string {
  return theme.fg(status, text);
}

/**
 * Chooses the summary status for a batch from its success and failure counts.
 *
 * @param successCount - Items that succeeded.
 * @param failureCount - Items that failed.
 * @returns Success, warning, or error.
 */
export function outcomeStatus(successCount: number, failureCount: number): ToolStatus {
  if (failureCount === 0) return "success";
  if (successCount === 0) return "error";
  return "warning";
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
export function shortLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Takes the first non-empty line of an error and collapses its whitespace, so a
 * provider chain does not flood an item row.
 *
 * @param message - The full error message.
 * @returns The short error text, or an empty string when there is none.
 */
export function shortError(message: string): string {
  const first = message
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ? shortLine(first) : "";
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
  const shownSubject = truncateSubject ? truncateToWidth(subject, contentWidth, "…") : subject;
  const shownError = truncateToWidth(error, contentWidth, "…");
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
    const clipped = truncateToWidth(message, Math.max(1, width - 2), "…");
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
