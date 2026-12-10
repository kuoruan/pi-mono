/**
 * Values more than one module has to agree on.
 *
 * Only constants that cross a module line live here: a value one module uses
 * stays beside that module, and a type stays with its domain — a module that
 * needs a type imports it from where the type is declared.
 */

import type { ProviderTool } from "#src/catalog/types.ts";

/**
 * Every capability a load resolves a slot for, in the order the prompts and
 * `/webbox status` report them.
 */
export const PROVIDER_TOOLS = [
  "search",
  "fetch",
  "answer",
] as const satisfies readonly ProviderTool[];

/** The provider each slot uses when the config names none. */
export const DEFAULT_PROVIDER_NAMES = { search: "brave", fetch: "http" } as const;

/** The environment variable a GitHub token is read from, for the API route. */
export const GITHUB_TOKEN_ENV_VAR = "GITHUB_TOKEN";

/** The configured-header target that applies to every origin. */
export const WILDCARD_ORIGIN = "*";

/**
 * Which responses are redirects, and how many a single request follows. Shared
 * by both loops that follow them: the page fetcher (re-validating every hop)
 * and a vendor call carrying configured headers (rebuilding them at the origin
 * seam).
 */
export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
export const MAX_REDIRECTS = 5;
