/**
 * GitHub interceptor options: the defaults, the two-tier opt-in resolution, and
 * the read of the user's stanza from the canonical pi-webbox config.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";

import { readConfig } from "#src/config/config.ts";

export interface GitHubInterceptorOptions {
  enabled?: boolean;
  maxRepoSizeMB?: number;
  cloneTimeoutSeconds?: number;
  clonePath?: string;
}

export interface ResolvedGitHubOptions {
  enabled: boolean;
  maxRepoSizeMB: number;
  cloneTimeoutSeconds: number;
  clonePath: string;
}

export const DEFAULTS: ResolvedGitHubOptions = {
  enabled: false,
  maxRepoSizeMB: 350,
  cloneTimeoutSeconds: 30,
  clonePath: join(tmpdir(), "pi-github-repos"),
};

/**
 * Resolves the interceptor's options from the two opt-in tiers.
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
    return {
      enabled,
      maxRepoSizeMB: userConfig.maxRepoSizeMB ?? DEFAULTS.maxRepoSizeMB,
      cloneTimeoutSeconds: userConfig.cloneTimeoutSeconds ?? DEFAULTS.cloneTimeoutSeconds,
      clonePath: userConfig.clonePath ?? DEFAULTS.clonePath,
    };
  }
  if (consumerDefault === true) return { ...DEFAULTS, enabled: true };
  return { ...DEFAULTS };
}

/**
 * Reads the `interceptors.github` stanza off the canonical config, so this
 * module and the config layer always see the same parsed object.
 *
 * @returns The stanza, or `undefined` when unset.
 */
export function readUserGitHubConfig(): boolean | GitHubInterceptorOptions | undefined {
  return readConfig().interceptors?.github as boolean | GitHubInterceptorOptions | undefined;
}
