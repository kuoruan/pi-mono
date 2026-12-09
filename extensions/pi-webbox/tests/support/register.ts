/**
 * One extension load, registered against the mock host.
 *
 * Every suite that drives the real registrations starts here, so the transports
 * a load gets are decided in one place: the page fetcher is the stub, and each
 * call may add the embedder options it is testing.
 */

import { registerWebTools } from "#src/extension.ts";
import { createInterceptorChain, type InterceptorChain } from "#src/fetch/interceptors/index.ts";

import { createMockPi, type CapturedPi, type MockPi } from "./pi.ts";
import { createTestPageFetcher } from "./transport.ts";

/** What a registered load produced. */
export interface RegisteredLoad extends MockPi {
  captured: CapturedPi;
  /** The chain this load consults; the helper keeps it so a suite can reset it. */
  chain: InterceptorChain;
}

/**
 * Registers the extension against a fresh mock host, with the network and the
 * interceptor chain substituted for the production ones.
 *
 * A test that needs to vary the options themselves calls `registerWebTools`
 * directly; this helper is the fixed, everyday assembly.
 *
 * @returns The host, what it captured, and the chain the load consults.
 */
export function registerAndCapture(): RegisteredLoad {
  const { pi, captured } = createMockPi();
  const chain = createInterceptorChain();
  registerWebTools(pi, {
    pageFetcher: createTestPageFetcher(),
    interceptorChain: chain,
  });
  return { pi, captured, chain };
}
