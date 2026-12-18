/**
 * The extension's assembly: what one load builds, and what its internal
 * callers or tests may override for that load.
 *
 * Everything this load registers is bound to that load: the catalog, the
 * interceptor chain, the page fetcher, the tool set and the provider behind each
 * tool. Nothing here reads module-level state, so a second load in one process
 * builds its own.
 *
 * Config lives at `<agent-dir>/webbox/config.json`; per-provider env vars (e.g.
 * `BRAVE_SEARCH_API_KEY`) win over it.
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import { loadProviderModules } from "#src/catalog/module-loader.ts";
import { BUILTIN_PROVIDERS } from "#src/catalog/registry.ts";
import type { PageFetcher } from "#src/catalog/types.ts";
import { registerWebSearchConfigCommand } from "#src/commands/webbox.ts";
import { createConfigStore, type ConfigStore } from "#src/config/config.ts";
import { createInterceptorChain, type InterceptorChain } from "#src/fetch/interceptors/index.ts";
import { ProviderCaller } from "#src/runtime/prepare.ts";
import { createSession, type WebboxSession } from "#src/session.ts";
import { createWebAnswerTool } from "#src/tools/web-answer.ts";
import { createWebCachedContentTool } from "#src/tools/web-cached-content.ts";
import { createWebFetchTool } from "#src/tools/web-fetch.ts";
import { createWebSearchTool } from "#src/tools/web-search.ts";

/**
 * What a caller may decide for one load instead of leaving to the defaults:
 * the interceptor opt-in, and the transports it runs with.
 *
 * Every field is optional and the production entry passes none of them, so the
 * defaults below are what Pi gets. The injected dependencies exist so tests can
 * run this package without the real network and without the `gh`/`git`
 * subprocesses. Passing `interceptorChain` is also how a caller keeps the
 * handle needed to `reset()` the chain it built.
 */
export interface RegisterOptions {
  /**
   * Config store for this load (config path, directories and environment view).
   * Defaults to the production agent dir and `process.env`.
   */
  configStore?: ConfigStore;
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
   * adapters are a separate matter — they are built per call and reach their
   * endpoint through `fetch` (or, under a proxy, their own dispatcher).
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
 * @param opts - Internal test/assembly overrides for this load.
 */
export async function registerWebTools(pi: ExtensionAPI, opts?: RegisterOptions): Promise<void> {
  // A second load in one process builds its own session (see the file header).
  const store = opts?.configStore ?? createConfigStore();
  const config = store.read();
  const session = createSession(
    await loadProviderModules({ builtin: BUILTIN_PROVIDERS, dir: store.paths.providersDir }),
    config,
    {
      store,
      pageFetcher: opts?.pageFetcher,
      interceptors:
        opts?.interceptorChain ??
        createInterceptorChain({ config: config.interceptors, consumer: opts?.interceptors }),
    },
  );

  // One tool per resolved slot. A slot is enabled unless the config disables it
  // with an explicit `null` or names a provider that cannot serve it; the
  // defaults (`duckduckgo` for search, `http` for fetch) mean a config with no
  // `provider` key registers the search and fetch tools. The answer slot has no default, so
  // `web_answer` exists only when the config names a provider for it. `/webbox`
  // is registered in every configuration — including one with every slot off,
  // where it is the only way back.
  const caller = new ProviderCaller(session);
  if (session.providers.search) {
    registerSchemaTool(pi, session, () => createWebSearchTool(caller));
  }
  if (session.providers.fetch) {
    registerSchemaTool(pi, session, () => createWebFetchTool(caller));
    if (session.contentCache) {
      pi.registerTool(createWebCachedContentTool(session.contentCache));
    }
  }
  if (session.providers.answer) {
    registerSchemaTool(pi, session, () => createWebAnswerTool(caller));
  }
  registerWebSearchConfigCommand(pi, session);
}

/**
 * Registers one schema-bearing tool and schedules its re-registration after a
 * same-set save.
 *
 * @param pi - The host API to register into.
 * @param session - The session that owns the schema refresh list.
 * @param create - Builds the current tool definition from live state.
 */
function registerSchemaTool(
  pi: ExtensionAPI,
  session: WebboxSession,
  create: () => ToolDefinition,
): void {
  const register = () => pi.registerTool(create());
  register();
  session.addSchemaRefresh(register);
}
