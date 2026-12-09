/**
 * Environment hygiene: every variable a provider declaration can read, cleared
 * before each test so a developer's shell cannot decide what the catalog offers.
 *
 * Derived from the catalog, not from a hand-kept list: a provider added with a
 * new variable is covered without touching this file.
 */

import { BUILTIN_PROVIDERS } from "#src/catalog/registry.ts";
import { baseUrlDeclarationFor, baseUrlScopes } from "#src/config/connections.ts";
import { GITHUB_TOKEN_ENV_VAR } from "#src/fetch/interceptors/github.ts";

/** The interceptor token is not a provider declaration; it is the one extra. */
const EXTRA_ENV_VARS = [GITHUB_TOKEN_ENV_VAR] as const;

/**
 * Deletes every environment variable the built-in providers declare, plus the
 * interceptor token.
 */
export function clearProviderEnv(): void {
  for (const meta of BUILTIN_PROVIDERS) {
    const spec = meta.connection?.baseUrl;
    const baseUrlEnv = baseUrlScopes(spec).flatMap(
      (scope) => baseUrlDeclarationFor(spec, scope)?.env ?? [],
    );
    for (const name of [...(meta.connection?.apiKey?.env ?? []), ...baseUrlEnv]) {
      delete process.env[name];
    }
  }
  for (const name of EXTRA_ENV_VARS) delete process.env[name];
}
