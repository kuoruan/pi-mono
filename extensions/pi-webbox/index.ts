/**
 * `pi-webbox` — the package's public surface, grouped by who reads it.
 *
 * The host calls the default export with its one argument. An embedder — a
 * program that registers this package itself — uses `registerWebTools` and
 * decides what `RegisterOptions` allows, including the transports it runs with
 * (`PageFetcher`, `InterceptorChain`, `createInterceptorChain`).
 *
 * A provider module under `<agent-dir>/webbox/providers/` writes its default
 * export against `defineProvider`, `ProviderDefinition`, the operation and
 * call-context types its functions are written in, and the `ProviderConnection`
 * and `ProviderOptionDeclaration` it declares.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerWebTools, type RegisterOptions } from "#src/extension.ts";

// An embedder.
export { registerWebTools };
export type { RegisterOptions };
export { createInterceptorChain, type InterceptorChain } from "#src/fetch/interceptors/index.ts";
export type { GitHubInterceptor } from "#src/fetch/interceptors/github.ts";
export type { UrlInterceptor } from "#src/fetch/interceptors/types.ts";
export type { PageFetcher, PageRequestOptions } from "#src/catalog/types.ts";

// A provider module: the helper, the provider shape, and the types its
// operations, contexts and `connection` declaration are written in.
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
  FetchCallContext,
  FetchContext,
  FetchFormat,
  FetchItemOutcome,
  FetchOperation,
  FetchPage,
  FetchPageOptions,
  FetchResponse,
  ProviderCallContext,
  ProviderConnection,
  ProviderCredentials,
  ProviderDefinition,
  ProviderHeaders,
  ProviderOptionDeclaration,
  ProviderOptions,
  ProviderRuntime,
  SearchCallContext,
  SearchContext,
  SearchFeatures,
  SearchOperation,
  SearchResponse,
  SearchResult,
  SingleUrlFetchOperation,
} from "#src/catalog/types.ts";

/**
 * The extension entry: what the host calls, with the host's one argument.
 *
 * @param pi - The host API to register into.
 */
export default async function piWebbox(pi: ExtensionAPI): Promise<void> {
  await registerWebTools(pi);
}
