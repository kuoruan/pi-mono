/**
 * The network ports, stubbed for suites that test how fetches are sequenced
 * (interceptors, dispatch, redirects, rendering) rather than the socket itself.
 *
 * A suite builds the fetcher it needs and hands it in — no module mocking:
 *
 * ```ts
 * const pageFetcher = createTestPageFetcher();
 * registerWebTools(pi, { pageFetcher });
 * ```
 *
 * The real transport is covered by `http-transport.test.ts`, which talks to a
 * real server on loopback, so nothing here needs to emulate undici.
 */

import type { PageFetcher } from "#src/catalog/types.ts";
import { createPageFetcher } from "#src/fetch/page.ts";
import type { FetchTransportInit, TransportResponse } from "#src/fetch/transport.ts";
import type { ResolveHost } from "#src/fetch/url-guard.ts";
import { FetchError } from "#src/support/errors.ts";

/** One recorded request. */
export interface TransportCall {
  url: string;
  headers: Record<string, string>;
  addresses: string[];
  /** The caller's cancellation signal, so a test can prove it was propagated. */
  signal?: AbortSignal;
}

/** What the next request answers with. */
type Reply = Response | ((call: TransportCall) => Response);

const queue: Reply[] = [];

/** Every request the port received, in order. */
export const transportCalls: TransportCall[] = [];

/** Every request released through `dispose`, in order. */
export const disposedCalls: TransportCall[] = [];

/**
 * The stand-in for `requestTransport`.
 *
 * @param target - The URL about to be requested.
 * @param init - Headers, cancellation and validated addresses.
 * @returns The queued answer for this hop, plus a recording `dispose`.
 */
export async function requestTransport(
  target: URL,
  init: FetchTransportInit,
): Promise<TransportResponse> {
  const call: TransportCall = {
    url: target.toString(),
    headers: init.headers,
    addresses: [...(init.addresses ?? [])],
    signal: init.signal,
  };
  transportCalls.push(call);
  // Faithful to the real port: an abort rejects instead of answering.
  if (init.signal?.aborted) throw new DOMException("This operation was aborted", "AbortError");
  const next = queue.shift();
  if (!next) throw new FetchError("invalid-request", `Unexpected transport request: ${call.url}`);
  const response = typeof next === "function" ? next(call) : next;
  let released = false;
  return {
    response,
    dispose: () => {
      // Faithful to the real port: `dispose` is idempotent, so a caller may
      // release on its error path and again in `finally` without doubling up.
      if (released) return;
      released = true;
      disposedCalls.push(call);
    },
  };
}

/**
 * Queues the reply for the next request(s).
 *
 * @param replies - One reply per expected hop.
 */
export function respondWith(...replies: Reply[]): void {
  queue.push(...replies);
}

/** Clears recorded hops and queued replies. */
export function resetTransport(): void {
  transportCalls.length = 0;
  disposedCalls.length = 0;
  queue.length = 0;
}

/**
 * A resolver that answers with one public address, so no test depends on DNS.
 *
 * @returns The one address every name resolves to.
 */
export const publicResolveHost: ResolveHost = async () => ["93.184.216.34"];

/** Options for a stubbed page fetcher. */
export interface TestPageFetcherOptions {
  /** Optional download limit for the fetcher. */
  maxDownloadSize?: number;
}

/**
 * A page fetcher over the stubbed ports.
 *
 * @param options - Fetch limits to apply to the stubbed fetcher.
 * @returns A fetcher whose requests land in `transportCalls`.
 */
export function createTestPageFetcher(options: TestPageFetcherOptions = {}): PageFetcher {
  return createPageFetcher({
    request: requestTransport,
    resolveHost: publicResolveHost,
    maxDownloadSize: options.maxDownloadSize,
  });
}
