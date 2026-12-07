/**
 * The shape both tools return: model-facing text, plus the structured details a
 * renderer or a caller reads. One declaration, so `web_search` and `web_fetch`
 * cannot describe their results differently.
 */

/** One block of model-facing text. */
export interface TextContentBlock {
  type: "text";
  text: string;
}

/** What a tool returns, with the details type of the tool that returns it. */
export interface TextToolResult<TDetails> {
  content: TextContentBlock[];
  details: TDetails;
}
