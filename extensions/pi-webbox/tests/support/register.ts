/**
 * One extension load, registered against the mock host.
 *
 * Every suite that drives the real registrations starts here, so the transports
 * a load gets are decided in one place: the page fetcher is the stub, and each
 * call may add the test options it is exercising.
 */

import { readConfig } from "#src/config/config.ts";
import { resolveMaxDownloadSize } from "#src/config/fetch-limits.ts";
import { registerWebTools } from "#src/extension.ts";
import { createInterceptorChain, type InterceptorChain } from "#src/fetch/interceptors/index.ts";

import { createMockCtx, createMockPi, type CapturedPi, type MockPi } from "./pi.ts";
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
export async function registerAndCapture(): Promise<RegisteredLoad> {
  const { pi, captured } = createMockPi();
  const config = readConfig();
  const chain = createInterceptorChain({ config: config.interceptors });
  await registerWebTools(pi, {
    pageFetcher: createTestPageFetcher({ maxDownloadSize: resolveMaxDownloadSize(config) }),
    interceptorChain: chain,
  });
  return { pi, captured, chain };
}

/**
 * Executes the registered `web_search` tool with default test arguments.
 *
 * @param captured - Tools captured by the mock host.
 * @param args - Tool parameters.
 * @returns The tool result.
 */
export async function executeSearch(captured: CapturedPi, args: Record<string, unknown>) {
  const tool = captured.tools.get("web_search");
  if (!tool) throw new Error("web_search tool is not registered");
  return tool.execute("tc", args, undefined, undefined, createMockCtx());
}
