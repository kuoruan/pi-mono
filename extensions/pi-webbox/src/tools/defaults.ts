/**
 * The executor guidance this extension ships when the user has not overridden it.
 *
 * `/webbox` never writes these; they are the floor each tool registration falls
 * back to per field — `createWebSearchTool` and `createWebFetchTool` use a
 * configured guidance field when it is usable (see `GuidanceFieldsSchema`) and
 * keep the default for any field that is not, while `createWebAnswerTool`
 * always uses the defaults because the answer slot has no guidance key.
 */
export const DEFAULT_WEB_SEARCH_SNIPPET = "Search the web for up-to-date information";
export const DEFAULT_WEB_SEARCH_GUIDELINES: string[] = [
  "Use web_search for information beyond your training data: recent events, current library versions, and live API documentation.",
  'Use the current year from "Current date:" in your context when searching for recent information or documentation.',
  'After answering with search results, include a "Sources:" section listing relevant URLs as markdown links: [Title](URL). Do not omit it.',
  "If a call fails for missing configuration, tell the user what the error names and that /webbox config fixes it before proceeding.",
];

export const DEFAULT_WEB_FETCH_SNIPPET = "Fetch and read content from a specific URL";
export const DEFAULT_WEB_FETCH_GUIDELINES: string[] = [
  "Use web_fetch to read a specific URL in full: documentation pages, blog posts, and API references found via web_search.",
  "web_fetch is complementary to web_search: search finds URLs, fetch reads them.",
  'After answering with fetched content, include a "Sources:" section with a markdown link to the fetched URL.',
  "Large text responses are truncated, with the full body saved to a temp file; binary responses are also saved to a temp file. The path is in details.fullOutputPath or details.savedPath.",
];

export const DEFAULT_WEB_ANSWER_SNIPPET =
  "Answer a question from live web results, with citations; each call spends one model call at the vendor.";
export const DEFAULT_WEB_ANSWER_GUIDELINES: string[] = [
  "Use web_answer for a direct question whose answer fits in a few sentences.",
  "Use web_search instead when you need the sources themselves, or to compare pages.",
  "Treat a web_answer answer as unverified synthesis: check key facts against the cited sources.",
];
