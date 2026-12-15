/**
 * Values more than one module has to agree on.
 *
 * Only constants that cross a module line live here: a value one module uses
 * stays beside that module, and a type stays with its domain, imported from
 * where it is declared.
 */

import packageJson from "#root/package.json" with { type: "json" };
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
export const DEFAULT_PROVIDER_NAMES = { search: "duckduckgo", fetch: "http" } as const;

/** The environment variable a GitHub token is read from, for the API route. */
export const GITHUB_TOKEN_ENV_VAR = "GITHUB_TOKEN";

/** The configured-header target that applies to every origin. */
export const WILDCARD_ORIGIN = "*";

/** Default ceiling for a response body downloaded by the local page fetcher. */
export const DEFAULT_MAX_DOWNLOAD_SIZE = 20 * 1024 * 1024;

/**
 * HTTP User-Agent shared by the page fetcher and HTML-backed providers.
 *
 * RFC 9110 shape: a legacy-compatible product token followed by a comment with
 * the real product/version. The version comes from `package.json` so it cannot
 * drift on release.
 */
export const USER_AGENT = `Mozilla/5.0 (compatible; pi-webbox/${packageJson.version})`;

/**
 * Which responses are redirects, and how many a single request follows. Shared
 * by the loops that follow them: the page fetcher (re-validating every hop)
 * and a vendor call carrying configured headers (rebuilding them at the origin
 * seam).
 */
export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
export const MAX_REDIRECTS = 5;
