/**
 * The page fetcher: the guarded HTTP pipeline that turns a body into text,
 * Markdown or the raw bytes, and the network boundary of the page path.
 * `web_fetch` uses it for the model's URLs; a module reaches it through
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

import type * as UnpdfModule from "unpdf";

import type {
  FetchFormat,
  FetchResponse,
  PageFetcher,
  PageRequestOptions,
} from "#src/catalog/types.ts";
import { MAX_REDIRECTS, REDIRECT_STATUSES, USER_AGENT } from "#src/constants.ts";
import { classifyHttpStatus, errorMessage, FetchError, isAbortError } from "#src/support/errors.ts";
import { mergeHeaders } from "#src/support/headers.ts";
import { routeFor, type ProxyRoute, type ProxySetting } from "#src/support/proxy.ts";

import { classify, type ContentKind } from "./content-type.ts";
import { extractTitle, htmlToText } from "./html-text.ts";
import { htmlToMarkdownBody } from "./markdown.ts";
import { requestTransport, type FetchTransportInit, type TransportResponse } from "./transport.ts";
import {
  assertFetchableUrl,
  parseAndAssertHttpUrl,
  type ResolveHost,
  systemResolveHost,
} from "./url-guard.ts";

const FETCH_ACCEPT_HEADER =
  "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5";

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
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const PDF_SIGNATURE = "%PDF-";
const BODY_TRUNCATION_NOTE = `[Body truncated at ${MAX_BODY_BYTES / (1024 * 1024)}MB while downloading]`;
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
 * Reads the body as bytes, refusing more than `limit` bytes.
 *
 * @param res - The response whose body to read.
 * @param limit - Maximum bytes to keep.
 * @returns The body bytes.
 */
async function readBodyBytesWithLimit(res: Response, limit: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new FetchError(
          "unsupported-content",
          `PDF exceeds the ${Math.floor(limit / (1024 * 1024))}MB size limit`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Extracts per-page text from PDF bytes through the local parser.
 *
 * @param bytes - The downloaded PDF bytes.
 * @param url - The requested URL, for error messages.
 * @param finalUrl - The URL after redirects.
 * @returns The rendered page-marked text and page count.
 */
async function extractPdfBody(
  bytes: Uint8Array,
  url: string,
  finalUrl: string,
): Promise<{ text: string; pageCount: number }> {
  const signature = new TextDecoder("latin1").decode(bytes.subarray(0, PDF_SIGNATURE.length));
  if (signature !== PDF_SIGNATURE) {
    throw new FetchError(
      "unsupported-content",
      `Invalid PDF from ${url}: missing ${PDF_SIGNATURE} signature`,
    );
  }
  let unpdf: typeof UnpdfModule;
  try {
    unpdf = await import("unpdf");
  } catch (error) {
    throw new FetchError("provider-error", `PDF support is unavailable: ${errorMessage(error)}`, {
      cause: error,
    });
  }
  let pdf: Awaited<ReturnType<typeof unpdf.getDocumentProxy>> | undefined;
  try {
    pdf = await unpdf.getDocumentProxy(bytes, {
      verbosity: 0,
      maxImageSize: 16_777_216,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
    } as never);
    const extracted = await unpdf.extractText(pdf, { mergePages: false });
    const pages = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text)];
    const pageCount = extracted.totalPages || pages.length;
    if (pages.every((page) => page.trim() === "")) {
      throw new FetchError(
        "content-quality",
        `PDF from ${finalUrl || url} has no extractable text (scanned or image-only PDFs are not supported; OCR is not performed)`,
      );
    }
    const text = pages
      .map((page, index) => `## Page ${index + 1}\n\n${page.trim()}`)
      .join("\n\n")
      .trim();
    return { text, pageCount };
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (isAbortError(error)) throw error;
    const name = error instanceof Error ? error.name : "";
    const message = errorMessage(error);
    if (name === "PasswordException" || /password/i.test(message)) {
      throw new FetchError(
        "unsupported-content",
        `PDF from ${finalUrl || url} is encrypted or password-protected`,
        { cause: error },
      );
    }
    throw new FetchError(
      "unsupported-content",
      `Failed to read PDF from ${finalUrl || url}: ${message}`,
      { cause: error },
    );
  } finally {
    try {
      await pdf?.loadingTask?.destroy?.();
    } catch {
      // Cleanup cannot mask the extraction result.
    }
  }
}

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
 * Turns a response body into the text the tool reports, and the page title when
 * the body was HTML.
 *
 * `raw` hands the body back as received; `markdown` and `text` read an HTML body
 * one way or the other. A body that is not HTML is already text, so every format
 * passes it through unchanged.
 *
 * @param res - The response whose body to read.
 * @param kind - What the response's content type is, from `classify`.
 * @param format - How the caller wants the body represented.
 * @param url - The URL the body came from, for resolving relative links.
 * @returns The text and whether the size cap truncated it.
 */
async function extractBodyAsText(
  res: Response,
  kind: ContentKind,
  format: FetchFormat,
  url: string,
): Promise<ExtractedBody> {
  const { text: body, truncated } = await readBodyWithLimit(res);
  // The note leads, not trails: callers truncate the head of this text, so a
  // trailing note on a 4MB body would be the first thing cut.
  const notice = truncated ? `${BODY_TRUNCATION_NOTE}\n\n` : "";
  if (format !== "raw" && kind === "html") {
    const converted = format === "markdown" ? htmlToMarkdownBody(body, url) : htmlToText(body);
    return { text: notice + converted, title: extractTitle(body) };
  }
  return { text: notice + body };
}

/** What a fetch needs from the outside world. */
export interface PageNetworkPorts {
  /** One HTTP request, connecting only to the addresses the caller approved. */
  request: (target: URL, init: FetchTransportInit) => Promise<TransportResponse>;
  /** Turns a hostname into every address it resolves to. */
  resolveHost: ResolveHost;
  /**
   * How this fetcher reaches the network for the page path. Absent or `direct`
   * keeps the address guard; a proxy route skips resolution, because the proxy
   * resolves the name and pinning the socket would no longer mean anything.
   */
  proxy?: ProxySetting;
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
  ): Promise<{ hop: TransportResponse; finalUrl: string }> {
    const { signal } = options ?? {};
    let current = url;
    // Each hop is validated *before* its request goes out, and the transport
    // connects only to the addresses that validation approved — a redirect can
    // neither reach a private target nor be left for the runtime to follow.
    for (let hopIndex = 0; hopIndex <= MAX_REDIRECTS; hopIndex++) {
      // Cancellation stops the chain here, before the next resolution: an aborted
      // call must not keep resolving names or opening sockets out of politeness.
      signal?.throwIfAborted();
      // A proxied hop is checked statically only: the proxy resolves the name,
      // so the address guard's answer would describe a request nobody made.
      const route: ProxyRoute = ports.proxy
        ? routeFor(ports.proxy, new URL(current))
        : { kind: "direct" };
      const target =
        route.kind === "proxy"
          ? { url: parseAndAssertHttpUrl(current), addresses: undefined, proxy: route.url }
          : { ...(await assertFetchableUrl(current, ports.resolveHost)), proxy: undefined };
      // Resolution can take a while; a cancel that arrived during it must stop
      // the request before it goes out, not after.
      signal?.throwIfAborted();
      // Configured headers are resolved per hop: a redirect can only receive
      // what was configured for the host it lands on.
      let hop: TransportResponse;
      try {
        hop = await ports.request(target.url, {
          signal,
          headers: mergeHeaders(REQUEST_HEADERS, options?.headersFor?.(target.url.origin)),
          addresses: target.addresses,
          proxy: target.proxy,
        });
      } catch (error) {
        if (isAbortError(error) || error instanceof FetchError) throw error;
        throw new FetchError("retryable-network", errorMessage(error), { cause: error });
      }
      const { response } = hop;
      if (!REDIRECT_STATUSES.has(response.status)) return { hop, finalUrl: target.url.toString() };
      const location = response.headers.get("location");
      if (!location) return { hop, finalUrl: target.url.toString() };
      // This hop is finished either way: drop its body and its agent before the
      // next one, so no unvalidated bank of connections accumulates.
      await releaseHop(hop);
      current = new URL(location, target.url).toString();
    }
    throw new FetchError(
      "provider-error",
      `Too many redirects (more than ${MAX_REDIRECTS}) fetching ${url}`,
    );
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
  ): Promise<{ hop: TransportResponse; finalUrl: string }> {
    const result = await fetchFollowingRedirects(url, options);
    if (!result.hop.response.ok) {
      await releaseHop(result.hop);
      // HTTP/2 has no reason phrase: the space before a missing one would read
      // as a typo in the one line that says what went wrong.
      const { status, statusText } = result.hop.response;
      throw new FetchError(
        classifyHttpStatus(status),
        `HTTP ${status}${statusText ? ` ${statusText}` : ""} for ${url}`,
        { status },
      );
    }
    return result;
  }

  return {
    async fetch(
      url: string,
      format: FetchFormat,
      options?: PageRequestOptions,
    ): Promise<FetchResponse> {
      const { hop: served, finalUrl } = await fetchUrlOrThrow(url, options);
      const { response } = served;
      try {
        // The refusal echoes the header as received: the model sees what the
        // server actually sent, parameters and casing included.
        const contentType = response.headers.get("content-type") ?? "";
        const kind = classify(contentType);
        if (kind === "unsupported") {
          throw new FetchError(
            "unsupported-content",
            `Unsupported content type: ${contentType}. web_fetch supports text pages only.`,
          );
        }
        const contentLengthHeader = response.headers.get("content-length");
        if (kind === "pdf") {
          if (format === "raw") {
            throw new FetchError(
              "unsupported-content",
              `Cannot fetch PDF from ${finalUrl || url} with format "raw": PDF content is extracted as text`,
            );
          }
          const bytes = await readBodyBytesWithLimit(response, MAX_PDF_BYTES);
          const { text, pageCount } = await extractPdfBody(bytes, url, finalUrl);
          return {
            text,
            contentType: contentType || undefined,
            contentLength: contentLengthHeader ? Number(contentLengthHeader) : undefined,
            originalContentType: contentType || undefined,
            pageCount,
            finalUrl,
          };
        }
        const { text, title } = await extractBodyAsText(response, kind, format, url);
        // `contentLength` stays what the header said, compressed bytes included:
        // it is a reported fact about the transfer, not the amount extracted.
        return {
          text,
          title,
          contentType: contentType || undefined,
          contentLength: contentLengthHeader ? Number(contentLengthHeader) : undefined,
        };
      } catch (error) {
        // A refused media type and a failed read abandon an unread body.
        await releaseHop(served);
        if (error instanceof FetchError || isAbortError(error)) throw error;
        throw new FetchError("retryable-network", errorMessage(error), { cause: error });
      } finally {
        // Covers every exit; `releaseHop` already disposed on the error paths, and
        // `dispose` is idempotent, so this only ever cleans up after a success.
        served.dispose();
      }
    },
  };
}

/**
 * The fetcher a load uses for the page path.
 *
 * @param proxy - The `proxy.fetch` setting; `direct` (the default) keeps the guard.
 * @returns A fetcher over the real transport and resolver.
 */
export function createSystemPageFetcher(proxy: ProxySetting = { kind: "direct" }): PageFetcher {
  return createPageFetcher({ request: requestTransport, resolveHost: systemResolveHost, proxy });
}

/** The direct fetcher: no proxy, so every hop is bound to a validated address. */
export const systemPageFetcher: PageFetcher = createSystemPageFetcher();
