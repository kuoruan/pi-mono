/**
 * The parts of the three tool rows that are one rule rather than three: the call
 * header, the in-flight line, the failure line, and the backend suffix.
 *
 * Each tool keeps its own success line and its own expanded preview — that is
 * where the three genuinely differ — so nothing here tries to be a generic row
 * builder.
 */

import type { AgentToolResult, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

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
 * @param backend - The provider name, when one ran.
 * @returns The line, with the backend in the muted colour when there is one.
 */
export function withBackend(theme: Theme, text: string, backend: string | undefined): string {
  return backend ? text + theme.fg("muted", ` · ${backend}`) : text;
}
