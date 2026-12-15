/**
 * HTML → plain text for `web_fetch`'s `text` format, and the page title.
 *
 * The conversion is a pipeline of regex passes over the raw string, in the one
 * order that keeps page structure and never re-reads decoded text as markup:
 * irrelevant blocks go first, block-level closers become line breaks, the tags
 * that remain become spaces, entities are decoded last-but-one, and whitespace
 * collapses. A tree-based parser would be more faithful, but this path exists
 * for the cheapest readable rendering.
 *
 * Only the page fetcher calls this, and only for an HTML body; a vendor that
 * returns text itself needs no conversion.
 */

import { decodeHTML } from "entities";

const SCRIPT_BLOCK_REGEX = /<script[\s\S]*?<\/script>/gi;
const STYLE_BLOCK_REGEX = /<style[\s\S]*?<\/style>/gi;
const NOSCRIPT_BLOCK_REGEX = /<noscript[\s\S]*?<\/noscript>/gi;
const BLOCK_CLOSER_REGEX =
  /<\/(p|div|h[1-6]|li|tr|br|blockquote|pre|section|article|header|footer|nav|details|summary)>/gi;
const SELF_CLOSING_BR_REGEX = /<br\s*\/?>/gi;
const ANY_REMAINING_TAG_REGEX = /<[^>]+>/g;
const TITLE_TAG_REGEX = /<title[^>]*>([\s\S]*?)<\/title>/i;
const HORIZONTAL_WHITESPACE_RUN = /[ \t\u00a0]+/g;
const BLANK_LINE_RUN = /\n{3,}/g;

function stripNonContentBlocks(html: string): string {
  return html
    .replace(SCRIPT_BLOCK_REGEX, "")
    .replace(STYLE_BLOCK_REGEX, "")
    .replace(NOSCRIPT_BLOCK_REGEX, "");
}

function convertBlockTagsToNewlines(text: string): string {
  return text.replace(BLOCK_CLOSER_REGEX, "\n").replace(SELF_CLOSING_BR_REGEX, "\n");
}

function stripRemainingTags(text: string): string {
  return text.replace(ANY_REMAINING_TAG_REGEX, " ");
}

function collapseWhitespace(text: string): string {
  return text.replace(HORIZONTAL_WHITESPACE_RUN, " ").replace(BLANK_LINE_RUN, "\n\n");
}

/**
 * Reads an HTML document as text, in the order the module note describes.
 *
 * @param html - The raw document.
 * @returns The readable text.
 */
export function htmlToText(html: string): string {
  let text = stripNonContentBlocks(html);
  text = convertBlockTagsToNewlines(text);
  text = stripRemainingTags(text);
  // Decode once after stripping tags so escaped markup stays text.
  text = decodeHTML(text);
  text = collapseWhitespace(text);
  return text.trim();
}

/**
 * Reads the document title, when it has one.
 *
 * @param html - The raw document.
 * @returns The decoded, single-line title, or `undefined`.
 */
export function extractTitle(html: string): string | undefined {
  const match = html.match(TITLE_TAG_REGEX);
  if (!match) return undefined;
  const text = decodeHTML(match[1].replace(ANY_REMAINING_TAG_REGEX, "")).trim();
  return text || undefined;
}
