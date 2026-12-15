/**
 * `get_web_content` — reads cached page content by opaque id.
 *
 * Registered only when both the fetch slot and the persistent cache are enabled
 * for this load. The tool never accepts a filesystem path; ids are random UUIDs
 * validated before an entry is read.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import type { WebboxSession } from "#src/session.ts";

import { renderCallLine, renderErrorLine, renderPartialLine } from "./render.ts";

const DEFAULT_LIMIT = 20_000;
const MAX_LIMIT = 50_000;
const FIND_CONTEXT_CHARS = 180;
const MAX_MATCHES = 20;

export interface WebContentDetails {
  contentId: string;
  url: string;
  totalChars: number;
  offset: number;
  returnedChars: number;
  totalLines: number;
  matchCount?: number;
  matches?: Array<{ offset: number; line: number; context: string }>;
}

function clampLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.floor(value), 1), MAX_LIMIT);
}

function normalizeOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(Math.floor(value), 0);
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

function findAllMatches(
  text: string,
  needle: string,
): Array<{ offset: number; line: number; context: string }> {
  const haystack = text.toLowerCase();
  const target = needle.toLowerCase();
  const matches: Array<{ offset: number; line: number; context: string }> = [];
  let from = 0;
  while (matches.length < MAX_MATCHES) {
    const offset = haystack.indexOf(target, from);
    if (offset < 0) break;
    const start = Math.max(0, offset - FIND_CONTEXT_CHARS);
    const end = Math.min(text.length, offset + needle.length + FIND_CONTEXT_CHARS);
    const context =
      `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`.replace(
        /\s+/g,
        " ",
      );
    matches.push({ offset, line: lineNumberAt(text, offset), context });
    from = offset + Math.max(needle.length, 1);
  }
  return matches;
}

/**
 * Registers `get_web_content` when the session has a content cache.
 *
 * @param pi - The host API to register into.
 * @param session - This load's session.
 */
export function registerWebContentTool(pi: ExtensionAPI, session: WebboxSession): void {
  if (!session.providers.fetch || !session.contentCache) return;
  const cache = session.contentCache;

  pi.registerTool({
    name: "get_web_content",
    label: "Get Web Content",
    description:
      "Read full cached content from a previous web_fetch call by contentId. Use offset/limit to page through long text, or findText to locate matching passages.",
    promptSnippet: "Read cached web page content by contentId",
    promptGuidelines: [
      "Use get_web_content with the contentId returned by web_fetch when a page was truncated or you need another section.",
      "Use findText to locate a specific passage without reading the whole page.",
    ],
    parameters: Type.Object({
      contentId: Type.String({
        description: "The contentId returned by web_fetch for cached content.",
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

    async execute(_toolCallId, params, _signal, onUpdate, _ctx) {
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
      const entry = await cache.getById(contentId);
      if (!entry) {
        throw new Error(`Cached content not found or expired: ${contentId}`);
      }
      const text = entry.text;
      const totalLines = text.split("\n").length;
      if (findText !== undefined) {
        if (findText.trim() === "") throw new Error("findText must not be empty.");
        const matches = findAllMatches(text, findText);
        const body =
          matches.length === 0
            ? `No matches for "${findText}" in cached content ${contentId}.`
            : [
                `**Matches for "${findText}" in ${entry.meta.url}:**`,
                "",
                ...matches.map(
                  (match) => `- line ${match.line}, char ${match.offset}: ${match.context}`,
                ),
              ].join("\n");
        return {
          content: [{ type: "text", text: body }],
          details: {
            contentId,
            url: entry.meta.url,
            totalChars: text.length,
            offset: 0,
            returnedChars: 0,
            totalLines,
            matchCount: matches.length,
            matches,
          } satisfies WebContentDetails,
        };
      }

      const offset = normalizeOffset(params.offset);
      const limit = clampLimit(params.limit);
      const slice = text.slice(offset, offset + limit);
      const returnedChars = slice.length;
      const totalChars = text.length;
      const header = `**Cached content:** ${entry.meta.url}\n**Content ID:** ${contentId}\n\n`;
      let body = header + slice;
      if (offset + returnedChars < totalChars) {
        body += `\n\n[Showing characters ${offset}-${offset + returnedChars} of ${totalChars}. Call get_web_content with offset=${offset + returnedChars} to continue.]`;
      } else if (offset >= totalChars && totalChars > 0) {
        body = `**Cached content:** ${entry.meta.url}\n**Content ID:** ${contentId}\n\n[Offset ${offset} is past the end of this content (${totalChars} characters).]`;
      }
      return {
        content: [{ type: "text", text: body }],
        details: {
          contentId,
          url: entry.meta.url,
          totalChars,
          offset,
          returnedChars: offset >= totalChars ? 0 : returnedChars,
          totalLines,
        } satisfies WebContentDetails,
      };
    },

    renderCall(args, theme) {
      const target = typeof args.contentId === "string" ? args.contentId : "";
      return renderCallLine(
        theme,
        "GetWebContent",
        target,
        args.findText ? ` find "${args.findText}"` : "",
      );
    },

    renderResult(result, { isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Reading...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = result.details as WebContentDetails | undefined;
      let text = theme.fg("success", "✓ Content");
      if (details?.matchCount !== undefined) {
        text += theme.fg(
          "muted",
          `: ${details.matchCount} match${details.matchCount === 1 ? "" : "es"}`,
        );
      } else if (details) {
        text += theme.fg("muted", `: ${details.returnedChars} of ${details.totalChars} chars`);
      }
      return new Text(text, 0, 0);
    },
  });
}
