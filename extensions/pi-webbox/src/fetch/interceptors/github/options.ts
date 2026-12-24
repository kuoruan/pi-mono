/**
 * GitHub interceptor options: the defaults, the tiered opt-in resolution, and
 * the read of the user's stanza from the canonical pi-webbox config.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";

import type { GitHubInterceptorOptions } from "#src/config/schema.ts";
import { parseByteSize } from "#src/support/bytes.ts";
import { parseDuration } from "#src/support/duration.ts";

export interface ResolvedGitHubOptions {
  enabled: boolean;
  maxRepoSizeBytes: number;
  cloneTimeoutMs: number;
  clonePath: string;
}

export const DEFAULTS: ResolvedGitHubOptions = {
  enabled: false,
  maxRepoSizeBytes: 350 * 1024 * 1024,
  cloneTimeoutMs: 30_000,
  clonePath: join(tmpdir(), "pi-github-repos"),
};

/**
 * Resolves the interceptor's options from the opt-in tiers.
 *
 * User config wins over the consumer's programmatic default. Object form
 * implies opt-in; `enabled: false` inside an object is redundant but accepted.
 * A boolean `false` at either tier turns the interceptor off.
 *
 * @param userConfig - The `interceptors.github` stanza, if the user set one.
 * @param consumerDefault - The default the registering consumer passed.
 * @returns The effective options.
 */
export function resolveGitHubOptions(
  userConfig: boolean | GitHubInterceptorOptions | undefined,
  consumerDefault: boolean | undefined,
): ResolvedGitHubOptions {
  if (userConfig === false) return { ...DEFAULTS, enabled: false };
  if (userConfig === true) return { ...DEFAULTS, enabled: true };
  if (userConfig && typeof userConfig === "object") {
    const enabled = userConfig.enabled ?? true;
    const maxRepoSizeBytes =
      typeof userConfig.maxRepoSize === "string"
        ? parseByteSize(userConfig.maxRepoSize, { requireUnit: true })
        : undefined;
    const cloneTimeoutMs =
      typeof userConfig.cloneTimeout === "string"
        ? parseDuration(userConfig.cloneTimeout)
        : undefined;
    return {
      enabled,
      maxRepoSizeBytes: maxRepoSizeBytes ?? DEFAULTS.maxRepoSizeBytes,
      cloneTimeoutMs: cloneTimeoutMs ?? DEFAULTS.cloneTimeoutMs,
      clonePath: userConfig.clonePath ?? DEFAULTS.clonePath,
    };
  }
  if (consumerDefault === true) return { ...DEFAULTS, enabled: true };
  return { ...DEFAULTS };
}
