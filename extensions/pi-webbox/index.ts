/**
 * `pi-webbox` — the package's public surface for user-authored provider modules.
 *
 * Pi loads the default export with its one argument. A provider module under
 * `<agent-dir>/webbox/providers/` writes its default export against
 * `defineProvider`, `ProviderDefinition`, the operation and call-context types
 * its functions are written in, and the connection and option declarations it
 * uses.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerWebTools } from "#src/extension.ts";

// A provider module: the helper, the provider shape, and the types its
// operations, contexts, connection and option declarations are written in.
export { defineProvider } from "#src/catalog/types.ts";
export type {
  AnswerCallContext,
  AnswerCitation,
  AnswerContext,
  AnswerOperation,
  AnswerResponse,
  BatchFetchOperation,
  FetchBatchCallContext,
  FetchBatchContext,
  FetchBinary,
  FetchCallContext,
  FetchContext,
  FetchFormat,
  FetchItemOutcome,
  FetchOperation,
  FetchPage,
  FetchPageOptions,
  FetchQualityCheck,
  FetchResponse,
  PageFetcher,
  PageRequestOptions,
  ProviderCallContext,
  ProviderConnection,
  ProviderCredentials,
  ProviderDefinition,
  ProviderHeaders,
  ProviderHeaderUsage,
  ProviderOptionDeclaration,
  ProviderOptions,
  ProviderRuntime,
  SearchCallContext,
  SearchContext,
  SearchFilterKey,
  SearchFilterPolicy,
  SearchFilters,
  SearchOperation,
  SearchResponse,
  SearchResult,
  SingleUrlFetchOperation,
} from "#src/catalog/types.ts";
export type { ProxySetting } from "#src/support/proxy.ts";

/**
 * The extension entry: what the host calls, with the host's one argument.
 *
 * @param pi - The host API to register into.
 */
export default async function piWebbox(pi: ExtensionAPI): Promise<void> {
  await registerWebTools(pi);
}
