/**
 * The request layer for `web_fetch`'s direct fetch.
 *
 * It exists so the guard can bind the connection to the addresses it validated:
 * a plain `fetch` re-resolves the name, reopening the gap between "we checked
 * 93.184.216.34" and "the socket connected elsewhere". Each request gets its own
 * undici `Agent` whose `connect.lookup` answers only with those addresses —
 * Host, SNI, certificate checks and content decoding stay undici's job. One
 * agent per request means no pooled connection can be reused by a hop that
 * skipped validation.
 */

import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

import { Agent, fetch } from "undici";

import { fetchViaRoute } from "#src/support/proxy-agents.ts";
import { normalizeHostname } from "#src/support/url.ts";
import { isNullOrUndef } from "#src/support/values.ts";

/**
 * One request: a URL already cleared by the guard, plus either the addresses its
 * socket may connect to or the proxy that carries it.
 */
export interface FetchTransportInit {
  signal?: AbortSignal;
  headers: Record<string, string>;
  /** The only addresses the socket may connect to. Not used when `proxy` is set. */
  addresses?: string[];
  /**
   * The proxy that carries the request. Set only for a hop the guard could not
   * bind to an address: the proxy resolves the name, so the socket's target is
   * the proxy and pinning would be a claim we cannot keep.
   */
  proxy?: string;
}

/**
 * A socket-level resolver that can only return the given addresses.
 *
 * @param addresses - The addresses the guard approved.
 * @returns The lookup function handed to undici's connector.
 */
export function pinnedLookup(addresses: string[]): LookupFunction {
  const records = addresses.map((address) => ({ address, family: isIP(address) }));
  return (_hostname, options, callback) => {
    const first = records[0];
    if (!first) {
      callback(new Error("No validated address for this request"), "", undefined);
      return;
    }
    if (typeof options === "object" && !isNullOrUndef(options) && "all" in options && options.all) {
      callback(null, records);
      return;
    }
    callback(null, first.address, first.family);
  };
}

/** One request's response, plus the only handle that can release its agent. */
export interface TransportResponse {
  /** The response, with its body still streaming. */
  response: Response;
  /**
   * Releases this request's agent, dropping any connection still open.
   * Idempotent; never throws.
   */
  dispose: () => void;
}

/**
 * Performs one `GET`, connecting only to the addresses the guard validated.
 * Redirects come back unresolved: the caller validates each hop.
 *
 * The caller owns the result and must `dispose` once the body is consumed,
 * cancelled or abandoned — one agent per request means nothing else releases it.
 *
 * @param target - The URL to request.
 * @param init - Headers, cancellation, and the validated addresses.
 * @returns The response and the only handle that can release its agent.
 */
export async function requestTransport(
  target: URL,
  init: FetchTransportInit,
): Promise<TransportResponse> {
  // Refuse a request the guard did not clear: no addresses, or a literal host
  // that is not one of them. `lookup` is never consulted for an IP literal, so
  // this is the only place that can hold the line for those.
  if (init.proxy) {
    if (init.addresses !== undefined) {
      throw new Error(`Refusing to pin and proxy ${target.hostname} in one request`);
    }
    // The shared proxy agent lives as long as the process, so this response has
    // nothing of its own to release.
    const response = await fetchViaRoute({ kind: "proxy", url: init.proxy }, target.toString(), {
      method: "GET",
      headers: init.headers,
      signal: init.signal,
      redirect: "manual",
    });
    return { response, dispose: () => {} };
  }

  const host = normalizeHostname(target.hostname);
  const addresses = init.addresses;
  if (addresses === undefined || addresses.length === 0) {
    throw new Error(`No validated address for ${target.hostname}`);
  }
  if (isIP(host) !== 0 && !addresses.includes(host)) {
    throw new Error(`Refusing to connect ${target.hostname}: not a validated address`);
  }

  const dispatcher = new Agent({ connect: { lookup: pinnedLookup(addresses) } });
  let released = false;
  const dispose = (): void => {
    if (released) return;
    released = true;
    // `destroy`, not `close`: `close` waits for in-flight requests to finish,
    // so an abandoned body would hold its connection until the peer gave up.
    // Every abandonment path cancels the body first; what is left to drop is
    // the socket, immediately.
    dispatcher.destroy().catch(() => {});
  };
  try {
    const response = await fetch(target, {
      method: "GET",
      headers: init.headers,
      signal: init.signal,
      redirect: "manual",
      dispatcher,
    });
    return { response: response as unknown as Response, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
