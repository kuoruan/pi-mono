/**
 * The executor guidance this extension ships when the user has not overridden it.
 *
 * `/webbox` never writes these; they are the floor each tool registration falls
 * back to per field — `registerWebSearchTool` and `registerWebFetchTool` use a
 * configured guidance field when it is usable (see `GuidanceFieldsSchema`) and
 * keep the default for any field that is not, while `registerWebAnswerTool`
 * always uses the defaults because the answer slot has no guidance key.
 */
export const DEFAULT_WEB_SEARCH_SNIPPET = "Search the web for up-to-date information";
export const DEFAULT_WEB_SEARCH_GUIDELINES: string[] = [
  "Use web_search for information beyond your training data — recent events, current library versions, live API documentation.",
  'Use the current year from "Current date:" in your context when searching for recent information or documentation.',
  'After answering using search results, include a "Sources:" section listing relevant URLs as markdown hyperlinks: [Title](URL). Never skip this.',
  "If a call fails for missing configuration, tell the user what the error names and that /webbox config fixes it before proceeding.",
];

export const DEFAULT_WEB_FETCH_SNIPPET = "Fetch and read content from a specific URL";
export const DEFAULT_WEB_FETCH_GUIDELINES: string[] = [
  "Use web_fetch to read the full content of a specific URL — documentation pages, blog posts, API references found via web_search.",
  "web_fetch is complementary to web_search: search finds URLs, fetch reads them.",
  'After answering using fetched content, include a "Sources:" section with a markdown hyperlink to the fetched URL.',
  "Large responses are truncated and spilled to a temp file — the temp path is reported in the result details.",
];

export const DEFAULT_WEB_ANSWER_SNIPPET =
  "Answer a question from live web results, with citations; costs one model call at the vendor.";
export const DEFAULT_WEB_ANSWER_GUIDELINES: string[] = [
  "Use web_answer for a direct question whose answer fits in a few sentences.",
  "Use web_search instead when you need the sources themselves, or to compare pages.",
  "Treat a web_answer answer as unverified synthesis: check key facts against the cited sources.",
];
