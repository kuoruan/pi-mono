/**
 * The page fetcher: the guarded HTTP pipeline that turns a body into text,
 * Markdown or the raw bytes, and the network boundary of the page path.
 * `web_fetch` uses it for the model's URLs; a module reaches it through
 * `fetchPage`.
 *
 * The network is a real seam: `createPageFetcher(ports)` builds a fetcher over
 * any transport and resolver, and `createSystemPageFetcher` is the one bound
 * to the real ones. Tests therefore substitute ports instead of replacing
 * modules.
 *
 * The order is the contract: validate the URL, then each redirect hop, before
 * its request; connect only to the addresses that validation returned; release
 * every abandoned hop. Extraction happens after the body is in hand.
 */

import type {
  FetchFormat,
  FetchResponse,
  HeaderMap,
  PageFetcher,
  PageRequestOptions,
} from "#src/catalog/types.ts";
import {
  DEFAULT_MAX_DOWNLOAD_SIZE,
  MAX_REDIRECTS,
  REDIRECT_STATUSES,
  USER_AGENT,
} from "#src/constants.ts";
import { resolveByteSize } from "#src/support/bytes.ts";
import { classifyHttpStatus, errorMessage, FetchError, isAbortError } from "#src/support/errors.ts";
import { mergeHeaders } from "#src/support/headers.ts";
import { capErrorBody, readErrorText } from "#src/support/http.ts";
import { extractPdfText } from "#src/support/pdf.ts";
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
const BODY_TRUNCATION_NOTE = `[Body truncated at ${MAX_BODY_BYTES / (1024 * 1024)}MB while downloading]`;
/** A stalled error body must not delay the HTTP error indefinitely. */
const ERROR_BODY_TIMEOUT_MS = 1000;
const REQUEST_HEADERS: HeaderMap = {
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
 * Summarizes a non-2xx response for the error message: its content type,
 * retry hint and, for text-like bodies, a short whitespace-normalized snippet.
 * Reading the body is best-effort and bounded, so a broken stream never masks
 * the HTTP status itself.
 *
 * @param response - The failed response whose headers and body to inspect.
 * @returns A suffix to append to the HTTP status line, or `""` when nothing
 * useful is present.
 */
async function httpErrorDetails(response: Response): Promise<string> {
  const parts: string[] = [];
  const contentType = response.headers.get("content-type")?.trim();
  if (contentType) parts.push(`Content-Type: ${contentType}`);
  const retryAfter = response.headers.get("retry-after")?.trim();
  if (retryAfter) parts.push(`Retry-After: ${retryAfter}`);
  const kind = classify(contentType ?? "").kind;
  if (kind === "html" || kind === "text") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ERROR_BODY_TIMEOUT_MS);
    try {
      const body = (await readErrorText(response, controller.signal)).replace(/\s+/g, " ").trim();
      const snippet = capErrorBody(body);
      if (snippet) parts.push(`Response: ${snippet}`);
    } catch {
      // A failed or stalled diagnostic read must not replace the HTTP status error.
    } finally {
      clearTimeout(timer);
    }
  }
  return parts.length > 0 ? ` (${parts.join("; ")})` : "";
}

/**
 * Formats a byte limit for error messages, keeping whole MiB readable.
 *
 * @param limit - The limit in bytes.
 * @returns The formatted limit.
 */
function formatByteLimit(limit: number): string {
  if (limit >= 1024 * 1024 && limit % (1024 * 1024) === 0) return `${limit / (1024 * 1024)}MB`;
  if (limit >= 1024 && limit % 1024 === 0) return `${limit / 1024}KB`;
  return `${limit} bytes`;
}

/**
 * Parses a response's Content-Length header.
 *
 * @param response - The response whose header to read.
 * @returns The declared length, or undefined when absent or invalid.
 */
function contentLengthOf(response: Response): number | undefined {
  const raw = response.headers.get("content-length");
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Checks the declared size before any body bytes are read.
 *
 * @param response - The response whose header to inspect.
 * @param limit - The maximum allowed bytes.
 * @param subject - What the error message calls the body.
 */
function assertContentLengthWithinLimit(response: Response, limit: number, subject: string): void {
  const contentLength = contentLengthOf(response);
  if (contentLength === undefined || contentLength <= limit) return;
  throw new FetchError(
    "unsupported-content",
    `${subject} exceeds the ${formatByteLimit(limit)} size limit (Content-Length: ${contentLength} bytes)`,
  );
}

/**
 * Reads the body as bytes, refusing more than `limit` bytes.
 *
 * @param res - The response whose body to read.
 * @param limit - Maximum bytes to keep.
 * @param subject - What the limit error calls the body.
 * @returns The body bytes.
 */
async function readBodyBytesWithLimit(
  res: Response,
  limit: number,
  subject: string,
): Promise<Uint8Array> {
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
          `${subject} exceeds the ${formatByteLimit(limit)} size limit`,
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
 * Reads a text body. Below the 4 MiB text cap, `maxDownloadSize` is a hard
 * limit; at or above it, the body is truncated at 4 MiB instead.
 *
 * @param res - The response whose body to read.
 * @param maxDownloadSize - The configured download limit.
 * @returns The decoded text and whether it was truncated.
 */
async function readBodyWithLimit(res: Response, maxDownloadSize: number): Promise<ReadBodyResult> {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  // When the configured download limit is below the text truncation cap it is
  // a hard cap; at or above it, the existing truncation behavior applies.
  const hardLimit = maxDownloadSize < MAX_BODY_BYTES;
  const limit = hardLimit ? maxDownloadSize : MAX_BODY_BYTES;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), truncated: false };
      const next = read + value.byteLength;
      if (next > limit) {
        await reader.cancel();
        if (hardLimit) {
          throw new FetchError(
            "unsupported-content",
            `Response exceeds the ${formatByteLimit(maxDownloadSize)} size limit`,
          );
        }
        // Decoding the whole chunk here would make the cap advisory: keep only
        // the bytes that fit, so the text is at most `MAX_BODY_BYTES` long.
        const fits = Math.max(limit - read, 0);
        text += decoder.decode(value.subarray(0, fits), { stream: true });
        return { text: text + decoder.decode(), truncated: true };
      }
      read = next;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

interface ExtractBodyAsTextParams {
  res: Response;
  kind: ContentKind;
  format: FetchFormat;
  url: string;
  maxDownloadSize: number;
}

/**
 * Turns a response body into the text the tool reports, and the page title when
 * the body was HTML.
 *
 * `raw` hands the body back as received; `markdown` and `text` read an HTML body
 * one way or the other. A body that is not HTML is already text, so every format
 * passes it through unchanged.
 *
 * @param params - The response, its classified content kind, the requested
 *   format, source URL and configured download limit.
 * @returns The text, with any truncation note, and the HTML title when present.
 */
async function extractBodyAsText(params: ExtractBodyAsTextParams): Promise<ExtractedBody> {
  const { res, kind, format, url, maxDownloadSize } = params;
  const { text: body, truncated } = await readBodyWithLimit(res, maxDownloadSize);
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
  /**
   * Maximum bytes one download may read. Defaults to 20 MiB. Text bodies are
   * truncated at 4 MiB; a lower limit rejects text bodies instead.
   */
  maxDownloadSize?: number;
}

/** What one validated hop needs to send its request. */
interface HopTarget {
  url: URL;
  addresses: string[] | undefined;
  proxy: string | undefined;
}

/** What turning a response into a `FetchResponse` needs. */
interface FetchResponseParams {
  url: string;
  format: FetchFormat;
  finalUrl: string;
  maxDownloadSize: number;
  signal?: AbortSignal;
}

/** Facts read from the response headers once, for every content kind. */
interface ResponseMeta {
  contentType: string;
  contentLength: number | undefined;
}

async function resolveHopTarget(current: string, ports: PageNetworkPorts): Promise<HopTarget> {
  // A proxied hop is checked statically only: the proxy resolves the name,
  // so the address guard's answer would describe a request nobody made.
  if (ports.proxy) {
    const route: ProxyRoute = routeFor(ports.proxy, new URL(current));
    if (route.kind === "proxy") {
      return { url: parseAndAssertHttpUrl(current), addresses: undefined, proxy: route.url };
    }
  }
  const checked = await assertFetchableUrl(current, ports.resolveHost);
  return { url: checked.url, addresses: checked.addresses, proxy: undefined };
}

interface RequestHopParams {
  ports: PageNetworkPorts;
  target: HopTarget;
  options: PageRequestOptions | undefined;
  signal: AbortSignal | undefined;
}

interface FetchHop {
  hop: TransportResponse;
  finalUrl: string;
}

async function requestHop(params: RequestHopParams): Promise<TransportResponse> {
  const { ports, target, options, signal } = params;
  // Configured headers are resolved per hop: a redirect can only receive
  // what was configured for the host it lands on.
  try {
    return await ports.request(target.url, {
      signal,
      headers: mergeHeaders(REQUEST_HEADERS, options?.headersFor?.(target.url.origin)),
      addresses: target.addresses,
      proxy: target.proxy,
    });
  } catch (error) {
    if (isAbortError(error) || error instanceof FetchError) throw error;
    throw new FetchError("retryable-network", errorMessage(error), { cause: error });
  }
}

function redirectLocation(hop: TransportResponse): string | undefined {
  if (!REDIRECT_STATUSES.has(hop.response.status)) return undefined;
  const location = hop.response.headers.get("location");
  return location || undefined;
}

function contentSubject(kind: ContentKind): string {
  if (kind === "pdf") return "PDF";
  if (kind === "binary") return "Binary response";
  return "Response";
}

async function readPdfResponse(
  response: Response,
  params: FetchResponseParams,
  meta: ResponseMeta,
): Promise<FetchResponse> {
  const bytes = await readBodyBytesWithLimit(
    response,
    params.maxDownloadSize,
    contentSubject("pdf"),
  );
  const { text, pageCount } = await extractPdfText(
    bytes,
    params.url,
    params.finalUrl,
    params.signal,
  );
  return {
    text,
    contentType: meta.contentType || undefined,
    contentLength: meta.contentLength,
    originalContentType: meta.contentType || undefined,
    pageCount,
    finalUrl: params.finalUrl,
  };
}

async function readBinaryResponse(
  response: Response,
  params: FetchResponseParams,
  meta: ResponseMeta,
  extension: string,
): Promise<FetchResponse> {
  const bytes = await readBodyBytesWithLimit(
    response,
    params.maxDownloadSize,
    contentSubject("binary"),
  );
  return {
    text: "",
    contentType: meta.contentType || undefined,
    contentLength: meta.contentLength,
    finalUrl: params.finalUrl,
    binary: { bytes, extension },
  };
}

async function readTextResponse(
  response: Response,
  params: FetchResponseParams,
  kind: ContentKind,
  meta: ResponseMeta,
): Promise<FetchResponse> {
  const { text, title } = await extractBodyAsText({
    res: response,
    kind,
    format: params.format,
    url: params.finalUrl || params.url,
    maxDownloadSize: params.maxDownloadSize,
  });
  // `contentLength` stays what the header said, compressed bytes included:
  // it is a reported fact about the transfer, not the amount extracted.
  return {
    text,
    title,
    contentType: meta.contentType || undefined,
    contentLength: meta.contentLength,
  };
}

async function buildPageResponse(
  served: TransportResponse,
  params: FetchResponseParams,
): Promise<FetchResponse> {
  const { response } = served;
  // The refusal echoes the header as received: the model sees what the
  // server actually sent, parameters and casing included.
  const contentType = response.headers.get("content-type") ?? "";
  const verdict = classify(contentType);
  if (verdict.kind === "unsupported") {
    throw new FetchError(
      "unsupported-content",
      `Unsupported content type: ${contentType}. web_fetch supports text, PDF and recognized binary types.`,
    );
  }
  const kind = verdict.kind;
  const contentLength = contentLengthOf(response);
  if (kind === "pdf" && params.format === "raw") {
    throw new FetchError(
      "unsupported-content",
      `Cannot fetch PDF from ${params.finalUrl || params.url} with format "raw": PDF content is extracted as text`,
    );
  }
  // The header is advisory, but checking it first avoids reading a body
  // the server already told us is too large; the streaming cap below
  // still enforces the same limit for a missing or lying header.
  assertContentLengthWithinLimit(response, params.maxDownloadSize, contentSubject(verdict.kind));
  const meta: ResponseMeta = { contentType, contentLength };
  if (verdict.kind === "pdf") return readPdfResponse(response, params, meta);
  if (verdict.kind === "binary") {
    return readBinaryResponse(response, params, meta, verdict.extension);
  }
  return readTextResponse(response, params, verdict.kind, meta);
}

/**
 * Builds a page fetcher over the given network ports.
 *
 * @param ports - The transport and resolver this fetcher may use.
 * @returns A fetcher whose every request goes through the host guard.
 */
export function createPageFetcher(ports: PageNetworkPorts): PageFetcher {
  const maxDownloadSize = resolveByteSize(ports.maxDownloadSize, DEFAULT_MAX_DOWNLOAD_SIZE);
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
  ): Promise<FetchHop> {
    const { signal } = options ?? {};
    let current = url;
    // Each hop is validated *before* its request goes out, and the transport
    // connects only to the addresses that validation approved — a redirect can
    // neither reach a private target nor be left for the runtime to follow.
    for (let hopIndex = 0; hopIndex <= MAX_REDIRECTS; hopIndex++) {
      // Cancellation stops the chain here, before the next resolution: an aborted
      // call must not keep resolving names or opening sockets out of politeness.
      signal?.throwIfAborted();
      const target = await resolveHopTarget(current, ports);
      // Resolution can take a while; a cancel that arrived during it must stop
      // the request before it goes out, not after.
      signal?.throwIfAborted();
      const hop = await requestHop({ ports, target, options, signal });
      const location = redirectLocation(hop);
      if (location === undefined) return { hop, finalUrl: target.url.toString() };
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
   * Validates then requests `url`, normalizing a transport failure into the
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
  ): Promise<FetchHop> {
    const result = await fetchFollowingRedirects(url, options);
    if (!result.hop.response.ok) {
      const { status, statusText } = result.hop.response;
      let details = "";
      try {
        details = await httpErrorDetails(result.hop.response);
      } finally {
        await releaseHop(result.hop);
      }
      // HTTP/2 has no reason phrase: the space before a missing one would read
      // as a typo in the one line that says what went wrong.
      throw new FetchError(
        classifyHttpStatus(status),
        `HTTP ${status}${statusText ? ` ${statusText}` : ""} for ${url}${details}`,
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
      try {
        return await buildPageResponse(served, {
          url,
          format,
          finalUrl,
          maxDownloadSize,
          signal: options?.signal,
        });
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
 * @param maxDownloadSize - Maximum bytes one download may read.
 * @returns A fetcher over the real transport and resolver.
 */
export function createSystemPageFetcher(
  proxy: ProxySetting = { kind: "direct" },
  maxDownloadSize: number = DEFAULT_MAX_DOWNLOAD_SIZE,
): PageFetcher {
  return createPageFetcher({
    request: requestTransport,
    resolveHost: systemResolveHost,
    proxy,
    maxDownloadSize,
  });
}

/** The direct fetcher: no proxy, so every hop is bound to a validated address. */
