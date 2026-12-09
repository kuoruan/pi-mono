/**
 * The dispatchers that carry a routed request: one shared agent per proxy, one
 * plain agent for direct, and the `fetch` bound to either.
 *
 * Nothing here is installed globally: the host, other extensions, `git`/`gh` and
 * a provider module's own requests keep whatever dispatcher they had. Shared
 * agents live as long as the process, so a response fetched through one has
 * nothing of its own to release.
 */

import { Agent, fetch as undiciFetch, ProxyAgent, type Dispatcher } from "undici";

import type { ProxyRoute } from "./proxy.ts";

/** What a routed request carries: every adapter sends a string body or none. */
export interface ProxyRequestInit {
  method?: string;
  headers?: Record<string, string> | Headers;
  /** Passed through as the caller built it; the call below is the one type cast. */
  body?: unknown;
  signal?: AbortSignal;
  redirect?: "manual" | "follow" | "error";
}

const proxyAgents = new Map<string, ProxyAgent>();
let directAgent: Agent | undefined;

/**
 * The shared dispatcher for one proxy.
 *
 * @param url - The proxy URL.
 * @returns The cached agent for it, created on first use.
 */
export function proxyDispatcher(url: string): ProxyAgent {
  const existing = proxyAgents.get(url);
  if (existing) return existing;
  const agent = new ProxyAgent(url);
  proxyAgents.set(url, agent);
  return agent;
}

/**
 * The dispatcher a direct request uses.
 *
 * Explicit, not the absence of one: the host may have installed an environment
 * proxy as the global dispatcher, and a direct route must not inherit it.
 *
 * @returns The shared plain agent.
 */
export function directDispatcher(): Agent {
  directAgent ??= new Agent();
  return directAgent;
}

/**
 * The dispatcher one route needs.
 *
 * @param route - Where the request goes.
 * @returns The proxy agent or the plain one.
 */
export function dispatcherFor(route: ProxyRoute): Dispatcher {
  return route.kind === "proxy" ? proxyDispatcher(route.url) : directDispatcher();
}

/**
 * `fetch` bound to a route's dispatcher, from the same undici this package
 * depends on — the host's global `fetch` refuses a dispatcher built elsewhere.
 *
 * @param route - Where the request goes.
 * @param target - The URL to request.
 * @param init - The request to make.
 * @returns The response, with its body still streaming.
 */
export function fetchViaRoute(
  route: ProxyRoute,
  target: string,
  init: ProxyRequestInit,
): Promise<Response> {
  return undiciFetch(target, {
    ...init,
    dispatcher: dispatcherFor(route),
  } as Parameters<typeof undiciFetch>[1]) as Promise<Response>;
}

/**
 * Closes and forgets every shared dispatcher. For tests: the agents hold sockets
 * that would otherwise outlive the suite.
 *
 * @returns A promise that settles once they are closed.
 */
export async function resetProxyDispatchers(): Promise<void> {
  const agents: Dispatcher[] = [...proxyAgents.values()];
  proxyAgents.clear();
  if (directAgent) {
    agents.push(directAgent);
    directAgent = undefined;
  }
  await Promise.all(agents.map((agent) => agent.close().catch(() => {})));
}
