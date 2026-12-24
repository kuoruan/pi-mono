/**
 * The failure policy every adapter shares: the non-2xx framing and the
 * empty-body message. Vendor-specific status hints are passed in by the
 * adapter that knows them.
 */
import type { HeaderMap } from "#src/catalog/types.ts";
import { MAX_REDIRECTS, REDIRECT_STATUSES } from "#src/constants.ts";
import { parseAndAssertHttpUrl } from "#src/fetch/url-guard.ts";
import { formatByteSize } from "#src/support/bytes.ts";
import { classifyHttpStatus, FetchError } from "#src/support/errors.ts";
import { fetchViaRoute } from "#src/support/proxy-agents.ts";
import { routeFor, type ProxySetting } from "#src/support/proxy.ts";
import { isHttpScheme } from "#src/support/url.ts";

export type ApiKind = "Search" | "Fetch" | "Answer";

/** How much of a failure body a message carries: enough to diagnose, not a page. */
const MAX_ERROR_BODY_CHARS = 300;
/** Enough bytes to show the capped error body without reading a whole response. */
const MAX_ERROR_READ_BYTES = 4 * 1024;
/** Ceiling for any vendor API response body; larger responses are rejected. */
const MAX_API_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Caps a failure body so the message stays readable and the transcript stays bounded.
 *
 * @param body - The response body, already read as text.
 * @returns The body itself, or as much of it as fits and an ellipsis.
 */
export function capErrorBody(body: string): string {
  return body.length <= MAX_ERROR_BODY_CHARS ? body : `${body.slice(0, MAX_ERROR_BODY_CHARS)}…`;
}

interface TextPrefix {
  text: string;
  exceeded: boolean;
}

/**
 * Reads at most `limit` bytes of a response body, cancelling the rest. An
 * optional abort signal lets a diagnostic read give up on a stalled peer.
 *
 * @param res - The response whose body to read.
 * @param limit - Maximum bytes to consume.
 * @param signal - Optional abort signal that cancels the read.
 * @returns The decoded prefix and whether the body grew past the limit.
 */
export async function readTextPrefix(
  res: Response,
  limit: number,
  signal?: AbortSignal,
): Promise<TextPrefix> {
  if (!res.body) return { text: "", exceeded: false };
  if (signal?.aborted) return { text: "", exceeded: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  const onAbort = (): void => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), exceeded: false };
      const next = total + value.byteLength;
      if (next > limit) {
        const fits = Math.max(limit - total, 0);
        text += decoder.decode(value.subarray(0, fits), { stream: true });
        await reader.cancel();
        return { text: text + decoder.decode(), exceeded: true };
      }
      total = next;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

/**
 * Reads a short failure body, bounded so an error response cannot exhaust memory.
 *
 * @param res - The failed response.
 * @param signal - Optional abort signal that cancels the read.
 * @returns The decoded prefix to pass to `capErrorBody`.
 */
export async function readErrorText(res: Response, signal?: AbortSignal): Promise<string> {
  return (await readTextPrefix(res, MAX_ERROR_READ_BYTES, signal)).text;
}

/**
 * Reads a successful response body with the vendor API size ceiling.
 *
 * @param res - The response to read.
 * @param label - The provider label used in errors.
 * @param kind - The API kind used in errors.
 * @param signal - Optional abort signal that cancels the read.
 * @returns The decoded body.
 * @throws FetchError when the body exceeds the size ceiling.
 */
export async function readResponseText(
  res: Response,
  label: string,
  kind: ApiKind,
  signal?: AbortSignal,
): Promise<string> {
  const { text, exceeded } = await readTextPrefix(res, MAX_API_RESPONSE_BYTES, signal);
  signal?.throwIfAborted();
  if (exceeded) {
    throw new FetchError(
      "provider-error",
      `${label} ${kind} API error (${res.status}): response exceeded ${formatByteSize(MAX_API_RESPONSE_BYTES)}`,
      { status: res.status },
    );
  }
  return text;
}

/** Per-status explanations an adapter adds after the API error status. */
export type HttpStatusHints = Readonly<Partial<Record<number, string>>>;

/** Options for building an API error response. */
export interface ApiErrorOptions {
  hints?: HttpStatusHints;
  signal?: AbortSignal;
}

/**
 * Builds the provider error for a non-2xx API response, with optional
 * adapter-specific status hints.
 *
 * @param label - The provider label used in the error.
 * @param kind - The API kind used in the error.
 * @param res - The failed response.
 * @param options - Optional status hints and abort signal for the error-body read.
 * @returns The provider error.
 */
export async function apiError(
  label: string,
  kind: ApiKind,
  res: Response,
  options: ApiErrorOptions = {},
): Promise<FetchError> {
  const { hints, signal } = options;
  const body = await readErrorText(res, signal);
  signal?.throwIfAborted();
  const hint = hints?.[res.status] ?? "";
  return new FetchError(
    classifyHttpStatus(res.status),
    `${label} ${kind} API error (${res.status})${hint}: ${capErrorBody(body)}`,
    { status: res.status },
  );
}

export function emptyContentError(label: string, url: string): FetchError {
  return new FetchError(
    "content-quality",
    `${label} Fetch API error: no content returned for ${url}`,
  );
}

export interface VendorEnvelope {
  success?: boolean;
  error?: unknown;
}

/**
 * Builds the provider error for an HTTP 2xx response whose envelope reports
 * failure.
 *
 * @param label - The provider label used in the error.
 * @param kind - The API kind used in the error.
 * @param raw - The parsed response envelope.
 * @param fallback - Message used when the envelope omits a string `error`.
 * @returns The provider error, capped to a readable length.
 */
export function vendorFailure(
  label: string,
  kind: ApiKind,
  raw: VendorEnvelope,
  fallback: string,
): Error {
  const detail = typeof raw.error === "string" ? raw.error : fallback;
  return new Error(`${label} ${kind} API error: ${capErrorBody(detail)}`);
}

function invalidJsonShape(label: string, kind: ApiKind, status: number): FetchError {
  return new FetchError(
    "provider-error",
    `${label} ${kind} API error (${status}): response was not a JSON object or array`,
    { status },
  );
}

// Parses a response body, naming the provider and status when the body is not
// JSON (a proxy's HTML error page, an empty 200) and never echoing that body.
// Read errors pass through untouched.
async function parseJsonBodyImpl<T>(
  res: Response,
  label: string,
  kind: ApiKind,
  signal?: AbortSignal,
): Promise<T | null> {
  const body = await readResponseText(res, label, kind, signal);
  signal?.throwIfAborted();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new FetchError(
      "provider-error",
      `${label} ${kind} API error (${res.status}): response was not valid JSON`,
      { status: res.status },
    );
  }
  if (parsed === null) {
    // Answer adapters intentionally treat a shapeless 200 as an empty answer.
    if (kind !== "Answer") throw invalidJsonShape(label, kind, res.status);
  } else if (typeof parsed !== "object") {
    throw invalidJsonShape(label, kind, res.status);
  }
  return parsed as T | null;
}

export async function parseJsonBody<T>(
  res: Response,
  label: string,
  kind: Exclude<ApiKind, "Answer">,
  signal?: AbortSignal,
): Promise<T>;
export async function parseJsonBody<T>(
  res: Response,
  label: string,
  kind: "Answer",
  signal?: AbortSignal,
): Promise<T | null>;
export async function parseJsonBody<T>(
  res: Response,
  label: string,
  kind: ApiKind,
  signal?: AbortSignal,
): Promise<T | null> {
  return parseJsonBodyImpl<T>(res, label, kind, signal);
}

// The tail the hosted adapters share: fail on a non-2xx status, then parse.
export async function readApiJson<T>(
  res: Response,
  label: string,
  kind: Exclude<ApiKind, "Answer">,
  signal?: AbortSignal,
): Promise<T>;
export async function readApiJson<T>(
  res: Response,
  label: string,
  kind: "Answer",
  signal?: AbortSignal,
): Promise<T | null>;
export async function readApiJson<T>(
  res: Response,
  label: string,
  kind: ApiKind,
  signal?: AbortSignal,
): Promise<T | null> {
  if (!res.ok) {
    const error = await apiError(label, kind, res, { signal });
    signal?.throwIfAborted();
    throw error;
  }
  return parseJsonBodyImpl<T>(res, label, kind, signal);
}

/**
 * What may still be sent once a redirect leaves the endpoint's origin: the ones
 * that describe the request, never the ones that authorize it. A blocklist is
 * no good here — an adapter's key can travel under any name it likes.
 */
const FORWARDED_ON_CROSS_ORIGIN = [
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "content-type",
  "user-agent",
] as const;

/**
 * Rebuilds a header set for a host the headers were not configured for.
 *
 * @param original - The headers the adapter built.
 * @returns Only the ones that describe the request rather than authorize it.
 */
function forwardedHeaders(original: RequestInit["headers"]): Headers {
  const source = new Headers(original);
  const kept = new Headers();
  for (const name of FORWARDED_ON_CROSS_ORIGIN) {
    const value = source.get(name);
    if (value !== null) kept.set(name, value);
  }
  return kept;
}

/** One provider's outbound call: `fetch`, plus the headers configured for it. */
export type VendorRequest = (url: string, init: RequestInit) => Promise<Response>;

/** What one hop of that call carries. */
interface VendorRequestInit {
  method?: string;
  body?: RequestInit["body"];
  headers: Headers;
  signal?: AbortSignal | null;
  redirect: "manual";
}

/** How one hop travels: the host's `fetch`, or a routed request. */
type Send = (url: string, request: VendorRequestInit) => Promise<Response>;

/**
 * Binds a provider's configured `api` headers to a request function.
 *
 * Redirects are followed here so the configured headers (and any adapter
 * credentials) stop applying at the first hop that leaves the original origin —
 * a request cannot carry a credential to a host it was not configured for,
 * whichever header name wraps it.
 *
 * @param custom - The provider's configured `api` headers.
 * @param proxy - The `api` proxy setting this call runs with. Absent means `direct`.
 * @returns The call the adapter makes instead of `fetch`.
 */
export function createVendorRequest(
  custom: HeaderMap | undefined,
  proxy?: ProxySetting,
): VendorRequest {
  const entries = Object.entries(custom ?? {});
  // Without a proxy this still uses the host's `fetch` through the manual
  // redirect loop, so the host proxy keeps applying while credentials stay
  // on the endpoint's origin.
  const routed = proxy !== undefined && proxy.kind !== "direct" ? proxy : undefined;
  return (url, init) => requestVendor(url, init, entries, routed);
}

function withCustomHeaders(
  original: RequestInit["headers"],
  custom: ReadonlyArray<readonly [string, string]>,
): Headers {
  const headers = new Headers(original);
  for (const [name, value] of custom) headers.set(name, value);
  return headers;
}

// The loop moves one hop; how that hop travels is decided once. Routed sends
// resolve per hop through `routeFor`, because `NO_PROXY` can exempt this one
// and not the next.
function vendorSender(proxy: ProxySetting | undefined, init: RequestInit): Send {
  return proxy
    ? (target, request) => fetchViaRoute(routeFor(proxy, new URL(target)), target, request)
    : (target, request) => fetch(target, { ...init, ...request });
}

interface VendorRequestState {
  method?: string;
  body?: RequestInit["body"];
  headers: Headers;
}

function hopRequest(init: RequestInit, state: VendorRequestState): VendorRequestInit {
  return {
    method: state.method,
    body: state.body,
    headers: state.headers,
    signal: init.signal,
    redirect: "manual",
  };
}

function redirectsToGet(status: number, method: string | undefined): boolean {
  if (status === 303) return true;
  return (status === 301 || status === 302) && method === "POST";
}

/**
 * Calls a provider's own API, adding the headers configured for it.
 *
 * @param url - The endpoint to call.
 * @param init - The request the adapter built.
 * @param custom - The provider's configured `api` headers, as name/value pairs.
 * @param proxy - The `api` proxy setting this call runs with. Absent means `direct`.
 * @returns The final response, its body still unread.
 * @throws Error for a redirect to another protocol, or a chain longer than the limit.
 */
async function requestVendor(
  url: string,
  init: RequestInit,
  custom: ReadonlyArray<readonly [string, string]>,
  proxy: ProxySetting | undefined,
): Promise<Response> {
  const origin = new URL(url).origin;
  // One header set, replaced as the chain moves: a hop that leaves the origin
  // takes the credentials with it, and coming back does not bring them along.
  let headers = withCustomHeaders(init.headers, custom);
  let current = url;
  let method = init.method;
  let body: RequestInit["body"] = init.body;
  const send = vendorSender(proxy, init);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await send(current, hopRequest(init, { method, body, headers }));
    if (!REDIRECT_STATUSES.has(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) return response;
    const next = new URL(location, current);
    await response.body?.cancel();
    if (!isHttpScheme(next.protocol)) {
      throw new Error(`Refusing to follow a redirect to ${next.protocol} from ${url}`);
    }
    // Leaving the origin drops configured credentials and any request body
    // that could carry one: never replay a secret to a host it was not for.
    // A cross-origin redirect also may not point a public endpoint at a
    // loopback, private or link-local literal target. Same-origin hops stay
    // exempt so a self-hosted provider on localhost keeps working. This checks
    // the URL literal only: the host fetch resolves the name, so a public name
    // resolving to a private address is not caught here.
    if (next.origin !== origin) {
      parseAndAssertHttpUrl(next.toString());
      headers = forwardedHeaders(init.headers);
      if (method !== "GET" && method !== "HEAD") method = "GET";
      body = undefined;
    }
    // A redirected POST is replayed as a GET where the protocol says so.
    if (redirectsToGet(response.status, method)) {
      method = "GET";
      body = undefined;
    }
    current = next.toString();
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}) fetching ${url}`);
}
