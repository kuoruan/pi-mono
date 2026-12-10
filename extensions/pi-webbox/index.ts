/**
 * `pi-webbox` — the package's public surface, grouped by who reads it.
 *
 * The host calls the default export with its one argument. An embedder — a
 * program that registers this package itself — uses `registerWebTools` and
 * decides what `RegisterOptions` allows, including the transports it runs with
 * (`PageFetcher`, `InterceptorChain`, `createInterceptorChain`).
 *
 * A custom provider module under `<agent-dir>/webbox/providers/` writes its
 * default export against `defineProvider`, `CustomProvider`, the types its
 * methods are written in, and the `ProviderConnection` it declares.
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

// A custom provider module: the helper, the provider shape, and the types its
// methods, contexts and `connection` declaration are written in.
export { defineProvider } from "#src/catalog/types.ts";
export type {
  AnswerCitation,
  AnswerContext,
  AnswerResponse,
  CustomAnswerContext,
  CustomFetchContext,
  CustomProvider,
  CustomSearchContext,
  FetchContext,
  FetchFormat,
  FetchPageOptions,
  FetchResponse,
  ProviderConnection,
  ProviderCredentials,
  ProviderHeaders,
  SearchContext,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";

/**
 * The extension entry: what the host calls, with the host's one argument.
 *
 * @param pi - The host API to register into.
 */
export default function piWebbox(pi: ExtensionAPI): void {
  registerWebTools(pi);
}
