/**
 * The shape both tools return: model-facing text, plus the structured details a
 * renderer or a caller reads.
 *
 * The host already declares a tool result; this narrows it instead of restating
 * it, so `web_search` and `web_fetch` cannot drift from what the host hands a
 * renderer — and cannot answer with content the model did not ask for.
 */

import type { AgentToolResult } from "@earendil-works/pi-coding-agent";

/** One block of model-facing text. */
export interface TextContentBlock {
  type: "text";
  text: string;
}

/** What a tool returns, with the details type of the tool that returns it. */
export type TextToolResult<TDetails> = Omit<AgentToolResult<TDetails>, "content"> & {
  content: TextContentBlock[];
};
