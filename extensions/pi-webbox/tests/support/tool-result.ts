/**
 * Reading a tool result in a test: the extension returns text-only content, but
 * the host types it as a text-or-image union, so the text has to be narrowed
 * once rather than cast at every assertion.
 */

import type { AgentToolResult } from "@earendil-works/pi-coding-agent";

/**
 * The text of a tool result's first content block.
 *
 * @param result - What the tool returned, if it returned anything.
 * @returns The text, or `""` when the result has no text block.
 */
export function resultText(result: AgentToolResult<unknown> | null | undefined): string {
  const [first] = result?.content ?? [];
  return first && "text" in first ? first.text : "";
}
