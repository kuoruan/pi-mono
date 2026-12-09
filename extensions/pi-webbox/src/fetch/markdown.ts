/**
 * HTML → Markdown for `web_fetch`'s `markdown` format.
 *
 * The conversion is `@mdream/js`: GitHub-flavoured Markdown (tables, code
 * fences, lists) from an HTML string, no DOM required. Two transforms sit on
 * top of the raw conversion, both aimed at what a model reads: elements that
 * carry navigation rather than content are dropped, and `clean()` strips
 * tracking parameters, fragment-only links and links with meaningless hrefs.
 *
 * The filter is a fixed tag list rather than a guess at "the main area": a
 * heuristic that misreads a page must cost formatting, never content.
 *
 * Only the page fetcher calls this — a vendor that returns Markdown itself
 * needs no conversion — and only for an HTML body, so the text here is never
 * decoded twice or handed markup it did not parse.
 */

import { htmlToMarkdown } from "@mdream/js";
import { clean } from "@mdream/js/clean";
import { filterPlugin } from "@mdream/js/plugins";

/** Chrome, not content: the tags a reader skips and a model only pays for. */
const NON_CONTENT_TAGS = [
  "nav",
  "footer",
  "aside",
  "form",
  "iframe",
  "button",
  "select",
  "textarea",
];

/**
 * Converts a page's HTML to Markdown.
 *
 * @param html - The document as received.
 * @param url - The URL it was fetched from, used to resolve relative links.
 * @returns The Markdown body, without the page's title or navigation.
 */
export function htmlToMarkdownBody(html: string, url: string): string {
  return htmlToMarkdown(html, {
    origin: new URL(url).origin,
    plugins: [filterPlugin({ exclude: NON_CONTENT_TAGS })],
    clean: clean(),
  });
}
