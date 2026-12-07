/**
 * `pi-webbox` — Pi extension entry point.
 *
 * Registers `web_search`, `web_fetch` and `/webbox`. The default export and
 * `RegisterOptions` are what a consumer programs against; the `DEFAULT_*`
 * snippets are exported so a consumer can reference the text it inherits. The
 * session is internal to the load: a consumer gets behaviour, not state.
 *
 * Config lives at `<agent-dir>/webbox/config.json`; per-provider env vars (e.g.
 * `BRAVE_SEARCH_API_KEY`) win over it.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { loadProviderModules } from "#src/catalog/custom.ts";
import { BUILTIN_PROVIDERS } from "#src/catalog/registry.ts";
import type { PageFetcher } from "#src/catalog/types.ts";
import { registerWebSearchConfigCommand } from "#src/commands/webbox.ts";
import { readConfig } from "#src/config/config.ts";
import { createInterceptorChain, type InterceptorChain } from "#src/fetch/interceptors/index.ts";
import { createSession } from "#src/session.ts";
import { registerWebFetchTool } from "#src/tools/web-fetch.ts";
import { registerWebSearchTool } from "#src/tools/web-search.ts";

export { defineProvider } from "#src/catalog/types.ts";
export type {
  CustomProvider,
  CustomFetchContext,
  FetchContext,
  PageFetcher,
  FetchResponse,
  CustomSearchContext,
  SearchContext,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
export { DEFAULT_WEB_FETCH_GUIDELINES, DEFAULT_WEB_FETCH_SNIPPET } from "#src/tools/defaults.ts";
export { DEFAULT_WEB_SEARCH_GUIDELINES, DEFAULT_WEB_SEARCH_SNIPPET } from "#src/tools/defaults.ts";

/**
 * What a caller may decide for one load instead of leaving to the defaults:
 * the interceptor opt-in, and the two transports it runs with.
 *
 * Every field is optional and the production entry passes none of them, so the
 * defaults below are what Pi gets. The two dependencies exist so an embedder
 * can run this package without the real network and without the `gh`/`git`
 * subprocesses — and so a caller that builds its own chain keeps the handle
 * needed to `reset()` it.
 */
export interface RegisterOptions {
  /**
   * Programmatic opt-in for the GitHub interceptor, for a caller that cannot
   * write the config file. The user's `interceptors` config still wins: it is
   * read after this and overrides it in either direction. Default OFF.
   */
  interceptors?: {
    github?: boolean;
  };
  /**
   * The page fetcher this load uses instead of the production one. It is the
   * only way to keep the *page pipeline* off the real network: that pipeline
   * pins its own undici dispatcher, so nothing else can intercept it. Provider
   * adapters are a separate matter — they call the global `fetch`.
   */
  pageFetcher?: PageFetcher;
  /**
   * The interceptor chain this load consults, instead of one built from
   * `interceptors`. A caller that supplies it holds the only handle that can
   * release the chain's clone directories; the default chain is built here and
   * never handed back, so its clones live until the process does.
   */
  interceptorChain?: InterceptorChain;
}

/**
 * Registers this extension's tools and its `/webbox` command.
 *
 * @param pi - The host API to register into.
 * @param opts - The embedder's opt-ins and, if it needs them, its own transports.
 */
export default function registerWebTools(pi: ExtensionAPI, opts?: RegisterOptions): void {
  // Everything this load registers is bound to this session: the catalog, the
  // interceptor chain, the page fetcher, the tool set and the provider behind
  // each tool. Nothing below reads module-level state, so a second load in one
  // process builds its own.
  const config = readConfig();
  const session = createSession(loadProviderModules({ builtin: BUILTIN_PROVIDERS }), config, {
    pageFetcher: opts?.pageFetcher,
    interceptors: opts?.interceptorChain ?? createInterceptorChain(opts?.interceptors),
  });

  // One tool per resolved slot. A slot is enabled unless the config disables it
  // with an explicit `null` or names a provider that cannot serve it; the
  // defaults (`brave` for search, `http` for fetch) mean a config with no
  // `provider` key registers both. `/webbox` is registered in every
  // configuration — including `{ search: null, fetch: null }`, where it is the
  // only way back.
  registerWebSearchTool(pi, session);
  registerWebFetchTool(pi, session);
  registerWebSearchConfigCommand(pi, session);
}
