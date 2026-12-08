/**
 * The page fetcher: the guarded HTTP pipeline that turns a body into text,
 * Markdown or the raw bytes, and the network boundary of the page path — what
 * `web_fetch` uses for the model's URLs and what a module reaches through
 * `fetchPage`.
 *
 * The network is a real seam: `createPageFetcher(ports)` builds a fetcher over
 * any transport and resolver, and `systemPageFetcher` is the one bound to the
 * real ones. Tests therefore substitute ports instead of replacing modules.
 *
 * The order is the contract: validate the URL, then each redirect hop, before
 * its request; connect only to the addresses that validation returned; release
 * every abandoned hop. Extraction happens after the body is in hand.
 */

import type {
  FetchFormat,
  FetchResponse,
  PageFetcher,
  PageRequestOptions,
} from "#src/catalog/types.ts";
import { mergeHeaders } from "#src/support/headers.ts";

import { htmlToMarkdownBody } from "./markdown.ts";
import { requestTransport, type FetchTransportInit, type TransportResponse } from "./transport.ts";
import {
  assertFetchableUrl,
  MAX_REDIRECTS,
  type ResolveHost,
  systemResolveHost,
} from "./url-guard.ts";

const USER_AGENT = "Mozilla/5.0 (compatible; pi-webbox/0.1.0)";
const FETCH_ACCEPT_HEADER =
  "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5";
const HTML_CONTENT_TYPE_TOKEN = "text/html";
/** What reading a body produced, and whether the cap cut it short. */
interface ReadBodyResult {
  text: string;
  truncated: boolean;
}

/** A body turned into text, with a page title when it was HTML. */
interface ExtractedBody {
  text: string;
  title?: string;
}

/**
 * Ceiling for a downloaded body, counted on the bytes actually read after
 * decompression.
 *
 * Nothing this tool keeps is anywhere near this size — the model sees at most
 * `DEFAULT_MAX_BYTES` — so the limit never affects a real page. It exists for
 * the hostile ones: a small gzip stream can expand into gigabytes, and reading
 * it to the end would exhaust memory before any truncation could happen. A
 * `Content-Length` cannot stand in for it (it describes the compressed, often
 * unknown, and always untrusted size), so the count is taken while reading.
 */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const BODY_TRUNCATION_NOTE = `[Body truncated at ${MAX_BODY_BYTES / (1024 * 1024)}MB while downloading]`;
/**
 * Application subtypes that carry text. `text/*` is allowed wholesale; this
 * set covers the structured-document types pages and APIs actually serve, plus
 * the `+json` / `+xml` suffix families handled separately below.
 */
const TEXTUAL_APPLICATION_SUBTYPES = new Set([
  "application/json",
  "application/xml",
  "application/xhtml+xml",
  "application/javascript",
  "application/ecmascript",
  "application/x-www-form-urlencoded",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/graphql",
]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SCRIPT_BLOCK_REGEX = /<script[\s\S]*?<\/script>/gi;
const STYLE_BLOCK_REGEX = /<style[\s\S]*?<\/style>/gi;
const NOSCRIPT_BLOCK_REGEX = /<noscript[\s\S]*?<\/noscript>/gi;
const BLOCK_CLOSER_REGEX =
  /<\/(p|div|h[1-6]|li|tr|br|blockquote|pre|section|article|header|footer|nav|details|summary)>/gi;
const SELF_CLOSING_BR_REGEX = /<br\s*\/?>/gi;
const ANY_REMAINING_TAG_REGEX = /<[^>]+>/g;
const TITLE_TAG_REGEX = /<title[^>]*>([\s\S]*?)<\/title>/i;
const HTML_ENTITY_REGEX = /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi;
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const HORIZONTAL_WHITESPACE_RUN = /[ \t]+/g;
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

/**
 * Decodes the entities that appear in page text, in one pass. An escaped entity
 * (`&amp;lt;`) stays literal: decoding it twice would turn text into markup.
 *
 * @param text - The text with entities still encoded.
 * @returns The decoded text.
 */
function decodeHtmlEntities(text: string): string {
  return text.replace(HTML_ENTITY_REGEX, (match, decimal, hex, named) => {
    if (named) return NAMED_ENTITIES[String(named).toLowerCase()] ?? match;
    const codePoint = decimal ? Number(decimal) : Number.parseInt(String(hex), 16);
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10_ffff) return match;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return match;
    return String.fromCodePoint(codePoint);
  });
}

function collapseWhitespace(text: string): string {
  return text.replace(HORIZONTAL_WHITESPACE_RUN, " ").replace(BLANK_LINE_RUN, "\n\n");
}

/**
 * The generic HTML-to-text pipeline, in the one order that keeps page structure
 * and never re-reads decoded text as markup.
 *
 * @param html - The raw document.
 * @returns The readable text.
 */
function htmlToText(html: string): string {
  let text = stripNonContentBlocks(html);
  text = convertBlockTagsToNewlines(text);
  text = stripRemainingTags(text);
  text = decodeHtmlEntities(text);
  text = collapseWhitespace(text);
  return text.trim();
}

/**
 * Reads the document title, when it has one.
 *
 * @param html - The raw document.
 * @returns The decoded, single-line title, or `undefined`.
 */
function extractTitle(html: string): string | undefined {
  const match = html.match(TITLE_TAG_REGEX);
  if (!match) return undefined;
  return match[1].replace(ANY_REMAINING_TAG_REGEX, "").trim() || undefined;
}

function isHtmlContentType(contentType: string): boolean {
  return contentType.includes(HTML_CONTENT_TYPE_TOKEN);
}

/**
 * The bare media type: lowercased, parameters (`; charset=utf-8`) dropped.
 *
 * @param logger - The raw `content-type` header value.
 * @returns The bare type.
 */
function mediaTypeOf(logger: string): string {
  return (logger.split(";")[0] ?? "").trim().toLowerCase();
}

/**
 * Whether the response carries text this tool can hand to the model.
 *
 * An absent header is allowed — plenty of plain-text endpoints omit it.
 * Everything else is an allowlist: `text/*`, `+json`/`+xml` suffixes, and the
 * known textual application types. Binary types are refused rather than
 * rendered as mojibake.
 *
 * @param contentType - The response media type.
 * @returns Whether the body may be read as text.
 */
function isTextualContentType(contentType: string): boolean {
  if (!contentType.trim()) return true;
  const type = mediaTypeOf(contentType);
  if (!type) return true;
  if (type.startsWith("text/")) return true;
  if (type.endsWith("+json") || type.endsWith("+xml")) return true;
  return TEXTUAL_APPLICATION_SUBTYPES.has(type);
}

function assertTextContentType(contentType: string): void {
  if (!isTextualContentType(contentType)) {
    throw new Error(
      `Unsupported content type: ${contentType}. web_fetch supports text pages only.`,
    );
  }
}
const REQUEST_HEADERS: Record<string, string> = {
  "User-Agent": USER_AGENT,
  Accept: FETCH_ACCEPT_HEADER,
};

/**
 * Releases one response: cancels its body, then drops its agent. A cancel
 * failure is swallowed so it can never mask the error being reported.
 *
 * @param hop - The response to release.
 */
async function releaseHop(hop: TransportResponse): Promise<void> {
  try {
    await hop.response.body?.cancel();
  } catch {
    // The body already failed or was consumed; there is nothing left to stop.
  }
  hop.dispose();
}

/**
 * Reads the body as text, stopping at `MAX_BODY_BYTES` of decompressed data.
 *
 * @param res - The response whose body to read.
 * @returns The text read, and whether the cap cut it short.
 */
async function readBodyWithLimit(res: Response): Promise<ReadBodyResult> {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), truncated: false };
      read += value.byteLength;
      if (read > MAX_BODY_BYTES) {
        // Decoding the whole chunk here would make the cap advisory: keep only
        // the bytes that fit, so the text is at most `MAX_BODY_BYTES` long.
        const fits = Math.max(MAX_BODY_BYTES - (read - value.byteLength), 0);
        text += decoder.decode(value.subarray(0, fits), { stream: true });
        await reader.cancel();
        return { text: text + decoder.decode(), truncated: true };
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Turns a response body into the text the tool reports.
 *
 * `raw` hands the body back as received; `markdown` and `text` read an HTML body
 * one way or the other. A body that is not HTML is already text, so every format
 * passes it through unchanged.
 *
 * @param res - The response whose body to read.
 * @param contentType - The response media type.
 * @param format - How the caller wants the body represented.
 * @param url - The URL the body came from, for resolving relative links.
 * @returns The text and whether the size cap truncated it.
 */
async function extractBodyAsText(
  res: Response,
  contentType: string,
  format: FetchFormat,
  url: string,
): Promise<ExtractedBody> {
  const { text: body, truncated } = await readBodyWithLimit(res);
  // The note leads, not trails: callers truncate the head of this text, so a
  // trailing note on a 4MB body would be the first thing cut.
  const notice = truncated ? `${BODY_TRUNCATION_NOTE}\n\n` : "";
  if (format !== "raw" && isHtmlContentType(contentType)) {
    const converted = format === "markdown" ? htmlToMarkdownBody(body, url) : htmlToText(body);
    return { text: notice + converted, title: extractTitle(body) };
  }
  return { text: notice + body };
}

/** The two things a fetch needs from the outside world. */
export interface PageNetworkPorts {
  /** One HTTP request, connecting only to the addresses the caller approved. */
  request: (target: URL, init: FetchTransportInit) => Promise<TransportResponse>;
  /** Turns a hostname into every address it resolves to. */
  resolveHost: ResolveHost;
}

/**
 * Builds a page fetcher over the given network ports.
 *
 * @param ports - The transport and resolver this fetcher may use.
 * @returns A fetcher whose every request goes through the host guard.
 */
export function createPageFetcher(ports: PageNetworkPorts): PageFetcher {
  /**
   * Fetches `url`, following up to `MAX_REDIRECTS` hops manually.
   *
   * Every hop is validated before it is requested and the socket only ever
   * connects to the addresses that validation returned. Each abandoned response
   * is released before the next request, so no agent outlives its hop.
   *
   * @param url - The URL to fetch.
   * @param options - Cancellation, and the headers each hop may add.
   * @returns The final response, still owned by the caller.
   * @throws Error when the request fails or the redirect chain is too long.
   */
  async function fetchFollowingRedirects(
    url: string,
    options: PageRequestOptions | undefined,
  ): Promise<TransportResponse> {
    const { signal } = options ?? {};
    let current = url;
    // Each hop is validated *before* its request goes out, and the transport
    // connects only to the addresses that validation approved — a redirect can
    // neither reach a private target nor be left for the runtime to follow.
    for (let hopIndex = 0; hopIndex <= MAX_REDIRECTS; hopIndex++) {
      // Cancellation stops the chain here, before the next resolution: an aborted
      // call must not keep resolving names or opening sockets out of politeness.
      signal?.throwIfAborted();
      const target = await assertFetchableUrl(current, ports.resolveHost);
      // Resolution can take a while; a cancel that arrived during it must stop
      // the request before it goes out, not after.
      signal?.throwIfAborted();
      // Configured headers are resolved per hop: a redirect can only receive
      // what was configured for the host it lands on.
      const hop = await ports.request(target.url, {
        signal,
        headers: mergeHeaders(REQUEST_HEADERS, options?.headersFor?.(target.url.origin)),
        addresses: target.addresses,
      });
      const { response } = hop;
      if (!REDIRECT_STATUSES.has(response.status)) return hop;
      const location = response.headers.get("location");
      if (!location) return hop;
      // This hop is finished either way: drop its body and its agent before the
      // next one, so no unvalidated bank of connections accumulates.
      await releaseHop(hop);
      current = new URL(location, target.url).toString();
    }
    throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}) fetching ${url}`);
  }

  /**
   * Validates then requests `url`, normalising a transport failure into the
   * message the model sees.
   *
   * @param url - The URL to fetch.
   * @param options - Cancellation, and the headers each hop may add.
   * @returns The response, still owned by the caller.
   * @throws Error for an invalid target or a failed request.
   */
  async function fetchUrlOrThrow(
    url: string,
    options: PageRequestOptions | undefined,
  ): Promise<TransportResponse> {
    const hop = await fetchFollowingRedirects(url, options);
    if (!hop.response.ok) {
      await releaseHop(hop);
      throw new Error(`HTTP ${hop.response.status} ${hop.response.statusText} for ${url}`);
    }
    return hop;
  }

  return {
    async fetch(
      url: string,
      format: FetchFormat,
      options?: PageRequestOptions,
    ): Promise<FetchResponse> {
      const served = await fetchUrlOrThrow(url, options);
      const { response } = served;
      try {
        const contentType = response.headers.get("content-type") ?? "";
        assertTextContentType(contentType);
        const { text, title } = await extractBodyAsText(response, contentType, format, url);
        // `contentLength` stays what the header said, compressed bytes included:
        // it is a reported fact about the transfer, not the amount extracted.
        const contentLengthHeader = response.headers.get("content-length");
        return {
          text,
          title,
          contentType: contentType || undefined,
          contentLength: contentLengthHeader ? Number(contentLengthHeader) : undefined,
        };
      } catch (error) {
        // A refused media type and a failed read both abandon an unread body.
        await releaseHop(served);
        throw error;
      } finally {
        // Covers every exit; `releaseHop` already disposed on the error paths, and
        // `dispose` is idempotent, so this only ever cleans up after a success.
        served.dispose();
      }
    },
  };
}

/** The fetcher bound to the real transport and resolver — the production one. */
export const systemPageFetcher: PageFetcher = createPageFetcher({
  request: requestTransport,
  resolveHost: systemResolveHost,
});
