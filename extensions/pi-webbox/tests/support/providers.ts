/**
 * Test-side adapters from the provider operation contract to the fetch engine.
 *
 * Suites that drive the engine directly use the production normalization from
 * `runtime/prepare.ts`, so their candidate shape matches the tool's.
 */

import {
  type FetchOperation,
  type ProviderCredentials,
  type ProviderRuntime,
} from "#src/catalog/types.ts";
import type { FetchChainCandidate } from "#src/fetch/engine.ts";
import { normalizeFetchCandidate } from "#src/runtime/prepare.ts";

/** What one prepared fetch call lends its operation. */
export interface TestFetchProviderOptions {
  name: string;
  creds?: ProviderCredentials;
  runtime?: ProviderRuntime;
  optionsValues?: Readonly<Record<string, string>>;
}

/**
 * Wraps a fetch operation as one engine candidate, with the same argument
 * mapping `web_fetch` uses for single-URL and batch operations.
 *
 * @param operation - The provider's fetch operation.
 * @param options - The provider name, credentials and runtime to bind.
 * @returns The engine candidate.
 */
export function fetchCandidateFor(
  operation: FetchOperation,
  options: TestFetchProviderOptions,
): FetchChainCandidate {
  const { name, creds = {}, runtime = {}, optionsValues } = options;
  return normalizeFetchCandidate(operation, {
    name,
    creds,
    runtime,
    optionsValues,
  });
}
