/**
 * The URL interceptor chain for one load: enabled interceptors, status
 * descriptions, and the way to release their resources.
 */

import type { WebToolsConfig } from "#src/config/schema.ts";

import { GitHubInterceptor } from "./github.ts";
import { resolveGitHubOptions, type ResolvedGitHubOptions } from "./github/options.ts";
import type { UrlInterceptor } from "./types.ts";

/** One interceptor's status, for `/webbox status`. */
export type InterceptorStatus =
  | { name: "github"; enabled: false }
  | { name: "github"; enabled: true; options: ResolvedGitHubOptions };

/** One enabled interceptor entry, plus its release hook. */
export interface InterceptorEntry {
  name: string;
  interceptor: UrlInterceptor;
  reset?(): void;
}

/** What a load hands its tools: the chain to consult, its status and reset hook. */
export interface InterceptorChain {
  /** The interceptors, in the order they get a URL. */
  readonly interceptors: readonly UrlInterceptor[];
  /** Enabled entries, in chain order. */
  readonly entries: readonly InterceptorEntry[];
  /** Status rows for every known interceptor, enabled or not. */
  describe(): readonly InterceptorStatus[];
  /** Releases every resource this chain created. */
  reset(): void;
}

/** Programmatic opt-in for internal callers. User config still wins (Tier 2 vs Tier 1). */
export type ConsumerOptIn = { github?: boolean };

export interface CreateInterceptorChainOptions {
  /** The config's `interceptors` stanza, read once by the load. */
  config?: WebToolsConfig["interceptors"];
  /** Programmatic opt-in from internal callers; end-user config overrides it. */
  consumer?: ConsumerOptIn;
}

/**
 * Builds the chain for one load from already-read configuration.
 *
 * @param options - The config stanza and any programmatic opt-in.
 * @returns The chain, with the GitHub interceptor when it resolved enabled.
 */
export function createInterceptorChain(
  options: CreateInterceptorChainOptions = {},
): InterceptorChain {
  const resolved = resolveGitHubOptions(options.config?.github, options.consumer?.github);
  const github = resolved.enabled ? new GitHubInterceptor(resolved) : null;
  const entries: InterceptorEntry[] = github
    ? [{ name: "github", interceptor: github, reset: () => github.reset() }]
    : [];
  return {
    interceptors: entries.map((entry) => entry.interceptor),
    entries,
    describe: () =>
      resolved.enabled
        ? [{ name: "github", enabled: true, options: resolved }]
        : [{ name: "github", enabled: false }],
    reset: () => {
      for (const entry of entries) entry.reset?.();
    },
  };
}
