/**
 * `web_cached_content` — reads cached page content by opaque id.
 *
 * Registered only when both the fetch slot and the persistent cache are enabled
 * for this load. The tool never accepts a filesystem path; ids are random UUIDs
 * validated before an entry is read.
 */

import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { ContentCache } from "#src/cache/content-cache.ts";
import type { TextToolResult } from "#src/support/result.ts";
import { isRecord } from "#src/support/values.ts";

import {
  fitMetaParts,
  formatCount,
  renderCallLine,
  renderErrorLine,
  renderPartialLine,
  renderStatusLine,
  responsiveText,
  collapseToOneLine,
  type MetaPart,
} from "./render.ts";

const DEFAULT_LIMIT = 20_000;
const MAX_LIMIT = 50_000;
const FIND_CONTEXT_CHARS = 180;
const MAX_MATCHES = 20;

interface CachedMatch {
  offset: number;
  line: number;
  context: string;
}

export interface WebCachedContentDetails {
  contentId: string;
  url: string;
  totalChars: number;
  offset: number;
  returnedChars: number;
  totalLines: number;
  matchCount?: number;
  matches?: CachedMatch[];
  matchesTruncated?: boolean;
}

function isWebCachedContentDetails(value: unknown): value is WebCachedContentDetails {
  return isRecord(value) && typeof value.contentId === "string" && typeof value.url === "string";
}

function clampLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.floor(value), 1), MAX_LIMIT);
}

function normalizeOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(Math.floor(value), 0);
}

interface FoldedText {
  folded: string;
  /**
   * Present only when folding changed the string length; maps each folded code unit to the
   * original offset where its character starts.
   */
  starts?: Uint32Array;
}

function foldText(text: string): FoldedText {
  const folded = text.toLowerCase();
  if (folded.length === text.length) return { folded };
  const starts = new Uint32Array(folded.length);
  let foldedIndex = 0;
  for (let i = 0; i < text.length;) {
    const codePoint = text.codePointAt(i);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    const lowerLength = char.toLowerCase().length;
    for (let unit = 0; unit < lowerLength && foldedIndex < starts.length; unit++) {
      starts[foldedIndex++] = i;
    }
    i += char.length;
  }
  return { folded, starts };
}

function codePointLengthAt(text: string, offset: number): number {
  const codePoint = text.codePointAt(offset);
  return codePoint === undefined ? 1 : codePoint > 0xffff ? 2 : 1;
}

interface MatchSearchResult {
  matches: CachedMatch[];
  truncated: boolean;
}

function findAllMatches(text: string, needle: string): MatchSearchResult {
  const { folded, starts } = foldText(text);
  const target = needle.toLowerCase();
  const matches: CachedMatch[] = [];
  let from = 0;
  let line = 1;
  let scannedTo = 0;
  while (true) {
    if (matches.length >= MAX_MATCHES) {
      return { matches, truncated: folded.indexOf(target, from) >= 0 };
    }
    const foldedOffset = folded.indexOf(target, from);
    if (foldedOffset < 0) break;
    const offset = starts?.[foldedOffset] ?? foldedOffset;
    const lastFoldedOffset = foldedOffset + Math.max(target.length, 1) - 1;
    const lastOriginalOffset = starts?.[lastFoldedOffset] ?? lastFoldedOffset;
    const endOriginal =
      lastOriginalOffset < text.length
        ? lastOriginalOffset + codePointLengthAt(text, lastOriginalOffset)
        : text.length;
    for (let i = scannedTo; i < offset && i < text.length; i++) {
      if (text[i] === "\n") line++;
    }
    scannedTo = offset;
    const start = Math.max(0, offset - FIND_CONTEXT_CHARS);
    const end = Math.min(text.length, endOriginal + FIND_CONTEXT_CHARS);
    const context =
      `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`.replace(
        /\s+/g,
        " ",
      );
    matches.push({ offset, line, context });
    from = foldedOffset + Math.max(target.length, 1);
  }
  return { matches, truncated: false };
}

interface FindEnvelopeOptions {
  contentId: string;
  text: string;
  totalLines: number;
  url: string;
  findText: string;
}

function buildFindEnvelope(options: FindEnvelopeOptions): TextToolResult<WebCachedContentDetails> {
  const { contentId, text, totalLines, url, findText } = options;
  if (findText.trim() === "") throw new Error("findText must not be empty.");
  const { matches, truncated } = findAllMatches(text, findText);
  let body =
    matches.length === 0
      ? `No matches for "${findText}" in cached content ${contentId}.`
      : [
          `**Matches for "${findText}" in ${url}:**`,
          "",
          ...matches.map((match) => `- line ${match.line}, char ${match.offset}: ${match.context}`),
        ].join("\n");
  if (truncated) {
    body += `\n\n[Showing the first ${matches.length} matches; more matches exist.]`;
  }
  return {
    content: [{ type: "text", text: body }],
    details: {
      contentId,
      url,
      totalChars: text.length,
      offset: 0,
      returnedChars: 0,
      totalLines,
      matchCount: matches.length,
      matches,
      ...(truncated ? { matchesTruncated: true } : {}),
    } satisfies WebCachedContentDetails,
  };
}

interface PageEnvelopeOptions {
  contentId: string;
  text: string;
  totalLines: number;
  url: string;
  rawOffset: unknown;
  rawLimit: unknown;
}

function buildPagedEnvelope(options: PageEnvelopeOptions): TextToolResult<WebCachedContentDetails> {
  const { contentId, text, totalLines, url, rawOffset, rawLimit } = options;
  const offset = normalizeOffset(rawOffset);
  const limit = clampLimit(rawLimit);
  const slice = text.slice(offset, offset + limit);
  const returnedChars = slice.length;
  const totalChars = text.length;
  const header = `**Cached content:** ${url}\n**Content ID:** ${contentId}\n\n`;
  let body = header + slice;
  if (offset + returnedChars < totalChars) {
    body += `\n\n[Showing characters ${offset}-${offset + returnedChars} of ${totalChars}. Call web_cached_content with offset=${offset + returnedChars} to continue.]`;
  } else if (offset >= totalChars && totalChars > 0) {
    body = `${header}[Offset ${offset} is past the end of this content (${totalChars} characters).]`;
  }
  return {
    content: [{ type: "text", text: body }],
    details: {
      contentId,
      url,
      totalChars,
      offset,
      returnedChars,
      totalLines,
    } satisfies WebCachedContentDetails,
  };
}

/**
 * Builds the `web_cached_content` definition for this load's content cache.
 *
 * @param contentCache - This load's persistent cache.
 * @returns The `web_cached_content` tool definition.
 */
export function createWebCachedContentTool(contentCache: ContentCache) {
  return defineTool({
    name: "web_cached_content",
    label: "Web Cached Content",
    description:
      "Read cached page content from a previous web_fetch call using its contentId. Use offset and limit to page through long text, or findText to locate matching passages.",
    promptSnippet: "Read cached web page content by contentId",
    promptGuidelines: [
      "Use web_cached_content with the contentId returned by web_fetch to read part of a cached page or continue after truncation.",
      "Use findText to locate a specific passage without reading the whole page.",
    ],
    parameters: Type.Object({
      contentId: Type.String({
        description: "The contentId returned by web_fetch for this cached page.",
      }),
      offset: Type.Optional(
        Type.Number({
          description: "Character offset to start reading from. Default: 0.",
          minimum: 0,
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: `Maximum characters to return (1-${MAX_LIMIT}). Default: ${DEFAULT_LIMIT}.`,
          minimum: 1,
          maximum: MAX_LIMIT,
        }),
      ),
      findText: Type.Optional(
        Type.String({
          description:
            "Case-insensitive text to locate in the cached content. Cannot be combined with offset or limit.",
        }),
      ),
    }),

    async execute(_toolCallId, params, _signal, onUpdate) {
      const contentId = typeof params.contentId === "string" ? params.contentId : "";
      const hasPagination = params.offset !== undefined || params.limit !== undefined;
      const findText = typeof params.findText === "string" ? params.findText : undefined;
      if (findText !== undefined && hasPagination) {
        throw new Error("findText cannot be combined with offset or limit.");
      }
      onUpdate?.({
        content: [{ type: "text", text: `Reading cached content ${contentId}...` }],
        details: { contentId, url: "", totalChars: 0, offset: 0, returnedChars: 0, totalLines: 0 },
      });
      const entry = await contentCache.getById(contentId);
      if (!entry) {
        throw new Error(`Cached content not found or expired: ${contentId}`);
      }
      const text = entry.text;
      const totalLines = entry.meta.lines;
      if (findText !== undefined) {
        return buildFindEnvelope({
          contentId,
          text,
          totalLines,
          url: entry.meta.url,
          findText,
        });
      }
      return buildPagedEnvelope({
        contentId,
        text,
        totalLines,
        url: entry.meta.url,
        rawOffset: params.offset,
        rawLimit: params.limit,
      });
    },

    renderCall(args, theme) {
      const target = typeof args.contentId === "string" ? args.contentId : "";
      const findText = typeof args.findText === "string" ? collapseToOneLine(args.findText) : "";
      return renderCallLine(
        theme,
        "WebCachedContent",
        target,
        findText ? ` find "${findText}"` : "",
      );
    },

    renderResult(result, { isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Reading...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = isWebCachedContentDetails(result.details) ? result.details : undefined;
      return responsiveText((width) => {
        const base = renderStatusLine(theme, "success", "Content");
        const parts: MetaPart[] = [];
        if (details?.matchCount !== undefined) {
          parts.push({
            text: theme.fg("muted", formatCount(details.matchCount, "match", "matches")),
            priority: 1,
          });
        } else if (details) {
          parts.push({
            text: theme.fg("muted", `${details.returnedChars} of ${details.totalChars} chars`),
            priority: 1,
          });
        }
        return fitMetaParts(base, parts, width);
      });
    },
  });
}
