/**
 * The failure policy every adapter shares: the non-2xx framing and the
 * empty-body message. Vendor-specific status hints stay in the adapters
 * (SearXNG and Ollama keep their own builders).
 */
import { MAX_REDIRECTS, REDIRECT_STATUSES } from "#src/constants.ts";
import { classifyHttpStatus, FetchError } from "#src/support/errors.ts";
import { fetchViaRoute } from "#src/support/proxy-agents.ts";
import { routeFor, type ProxySetting } from "#src/support/proxy.ts";
import { isHttpScheme } from "#src/support/url.ts";

export type ApiKind = "Search" | "Fetch" | "Answer";

/** How much of a failure body a message carries: enough to diagnose, not a page. */
const MAX_ERROR_BODY_CHARS = 300;

/**
 * Caps a failure body so the message stays readable and the transcript stays bounded.
 *
 * @param body - The response body, already read as text.
 * @returns The body itself, or as much of it as fits and an ellipsis.
 */
export function capErrorBody(body: string): string {
  return body.length <= MAX_ERROR_BODY_CHARS ? body : `${body.slice(0, MAX_ERROR_BODY_CHARS)}…`;
}

export async function apiError(label: string, kind: ApiKind, res: Response): Promise<Error> {
  const body = await res.text();
  return new FetchError(
    classifyHttpStatus(res.status),
    `${label} ${kind} API error (${res.status}): ${capErrorBody(body)}`,
    { status: res.status },
  );
}

export function emptyContentError(label: string, url: string): Error {
  return new FetchError(
    "content-quality",
    `${label} Fetch API error: no content returned for ${url}`,
  );
}

// Parses a response body, naming the provider and status when the body is not
// JSON (a proxy's HTML error page, an empty 200) and never echoing that body.
// Read errors pass through untouched.
export async function parseJsonBody<T>(res: Response, label: string, kind: ApiKind): Promise<T> {
  const body = await res.text();
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new FetchError(
      "provider-error",
      `${label} ${kind} API error (${res.status}): response was not valid JSON`,
      { status: res.status },
    );
  }
}

// The tail the hosted adapters share: fail on a non-2xx status, then parse.
export async function readApiJson<T>(res: Response, label: string, kind: ApiKind): Promise<T> {
  if (!res.ok) throw await apiError(label, kind, res);
  return parseJsonBody<T>(res, label, kind);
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
  signal?: AbortSignal;
  redirect: "manual";
}

/** How one hop travels: the host's `fetch`, or a routed request. */
type Send = (url: string, request: VendorRequestInit) => Promise<Response>;

/**
 * Binds a provider's configured `api` headers to a request function.
 *
 * Without configured headers the result is `fetch` as-is. With them, redirects
 * are followed here and the configured headers stop applying at the first hop
 * that leaves the original origin — a request cannot carry a credential to a
 * host it was not configured for, whichever header name wraps it.
 *
 * @param custom - The provider's configured `api` headers.
 * @param proxy - The `api` proxy setting this call runs with. Absent means `direct`.
 * @returns The call the adapter makes instead of `fetch`.
 */
export function createVendorRequest(
  custom: Readonly<Record<string, string>> | undefined,
  proxy?: ProxySetting,
): VendorRequest {
  const entries = Object.entries(custom ?? {});
  // Without a proxy this stays the host's `fetch`: nothing about the request
  // changes, and a process-level proxy the host enabled keeps applying.
  const routed = proxy !== undefined && proxy.kind !== "direct" ? proxy : undefined;
  if (entries.length === 0 && !routed) return fetch;
  return (url, init) => requestVendor(url, init, entries, routed);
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
  let headers = new Headers(init.headers);
  for (const [name, value] of custom) headers.set(name, value);

  let current = url;
  let method = init.method;
  let body: RequestInit["body"] = init.body;

  // The loop moves one hop; how that hop travels is decided once. Routed sends
  // resolve per hop through `routeFor`, because `NO_PROXY` can exempt this one
  // and not the next.
  const send: Send = proxy
    ? (target, request) => fetchViaRoute(routeFor(proxy, new URL(target)), target, request)
    : (target, request) => fetch(target, { ...init, ...request });

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const request: VendorRequestInit = {
      method,
      body,
      headers,
      signal: init.signal ?? undefined,
      redirect: "manual",
    };
    const response = await send(current, request);
    if (!REDIRECT_STATUSES.has(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) return response;
    const next = new URL(location, current);
    await response.body?.cancel();
    if (!isHttpScheme(next.protocol)) {
      throw new Error(`Refusing to follow a redirect to ${next.protocol} from ${url}`);
    }
    // The configured headers are gone with the rest: this is a host they were
    // not configured for.
    if (next.origin !== origin) headers = forwardedHeaders(init.headers);
    // A redirected POST is replayed as a GET where the protocol says so.
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === "POST")
    ) {
      method = "GET";
      body = undefined;
    }
    current = next.toString();
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}) fetching ${url}`);
}
