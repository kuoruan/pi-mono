/**
 * The URL interceptor chain: what one load built, and which GitHub interceptor
 * (if any) it contains.
 *
 * The chain is a value, not module state: `createInterceptorChain` returns it,
 * the session holds it, and `web_fetch` and `/webbox status` read it from there. A
 * second load in one process therefore cannot change what the first one uses —
 * the same rule the provider catalog follows. Nothing here is retained between
 * loads, so releasing a chain's clones is its owner's call (`chain.reset()`).
 */

import { GITHUB_TOKEN_ENV_VAR, GitHubInterceptor } from "./github.ts";
import { readUserGitHubConfig, resolveGitHubOptions } from "./github/options.ts";
import type { UrlInterceptor } from "./types.ts";

export { GITHUB_TOKEN_ENV_VAR };

/** What a load hands its tools: the chain to consult, and the way to release it. */
export interface InterceptorChain {
  /** The interceptors, in the order they get a URL. */
  readonly interceptors: readonly UrlInterceptor[];
  /** The GitHub interceptor, when it is on; `/webbox status` reports from it. */
  readonly github: GitHubInterceptor | null;
  /** Releases every clone this chain created. */
  reset(): void;
}

/** What a consumer may opt into. User config still wins (Tier 2 vs Tier 1). */
export interface BuildInterceptorsOptions {
  github?: boolean;
}

/**
 * Builds the chain for one load.
 *
 * @param consumer - The embedder's opt-in; end-user config overrides it.
 * @returns The chain, with the GitHub interceptor when it resolved enabled.
 */
export function createInterceptorChain(consumer?: BuildInterceptorsOptions): InterceptorChain {
  const resolved = resolveGitHubOptions(readUserGitHubConfig(), consumer?.github);
  const github = resolved.enabled ? new GitHubInterceptor(resolved) : null;
  return {
    interceptors: github ? [github] : [],
    github,
    reset: () => github?.reset(),
  };
}
