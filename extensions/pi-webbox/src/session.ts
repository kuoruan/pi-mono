/**
 * One extension load: immutable services, plus the live tool bindings a
 * same-set `/webbox` save can move.
 *
 * Registration has no undo, so a save that changes the tool set cannot be
 * applied to the running load; `/webbox status` reports that pending state.
 */

import {
  type ContentCache,
  createContentCache,
  resolveCacheSettings,
} from "#src/cache/content-cache.ts";
import type { PageFetcher, ProviderCatalog, ProviderTool } from "#src/catalog/types.ts";
import type { ConfigEnvironment, ConfigStore } from "#src/config/config.ts";
import { createConfigStore } from "#src/config/config.ts";
import { resolveMaxDownloadSize } from "#src/config/fetch-limits.ts";
import { proxySettingsFor } from "#src/config/proxy.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import type { ActiveProvider, ToolScope } from "#src/config/slots.ts";
import {
  activeProviderOf,
  isSlotEnabled,
  providerChainOf,
  resolveToolScope,
} from "#src/config/slots.ts";
import { PROVIDER_TOOLS } from "#src/constants.ts";
import type { InterceptorChain } from "#src/fetch/interceptors/index.ts";
import { createSystemPageFetcher } from "#src/fetch/page.ts";

/**
 * The provider each registered tool uses, with the tier that decided it. Keyed
 * by capability, so one list defines the slots (`PROVIDER_TOOLS`).
 */
export type SessionProviders = Readonly<Partial<Record<ProviderTool, ActiveProvider>>>;

/** What a config, once resolved, would change about the running load. */
export interface SessionChange {
  /**
   * The registered tool set differs. Registration has no undo, so only a
   * restart can apply this.
   */
  toolsChanged: boolean;
  /** A tool that would stay registered points at a different provider. */
  bindingsChanged: boolean;
}

/**
 * The session resolves the slots once, and every later question — which tool is
 * enabled, which provider backs it — is answered from that one result.
 *
 * @param scope - The resolved slots.
 * @returns The provider behind each slot that has one.
 */
export function bindingsOf(scope: ToolScope): SessionProviders {
  const bindings: Partial<Record<ProviderTool, ActiveProvider>> = {};
  for (const tool of PROVIDER_TOOLS) bindings[tool] = activeProviderOf(scope[tool]);
  return Object.freeze(bindings);
}

function diffSession(
  scope: ToolScope,
  providers: SessionProviders,
  next: ToolScope,
): SessionChange {
  return {
    toolsChanged: PROVIDER_TOOLS.some(
      (tool) => isSlotEnabled(scope[tool]) !== isSlotEnabled(next[tool]),
    ),
    // A slot that stays off has no provider to compare, so it cannot move one.
    // Compare the whole chain: changing only a fallback entry is a binding change.
    bindingsChanged: PROVIDER_TOOLS.some(
      (tool) =>
        isSlotEnabled(next[tool]) &&
        providerChainOf(activeProviderOf(next[tool])).join("\0") !==
          providerChainOf(providers[tool]).join("\0"),
    ),
  };
}

/** What a load may lend the session instead of the production network. */
export interface SessionOptions {
  /** The interceptor chain this load consults. */
  interceptors: InterceptorChain;
  /** The page fetcher every provider in this load will use. */
  pageFetcher?: PageFetcher;
  /** Test/embedder override for the content cache. */
  contentCache?: ContentCache | null;
  /** Config store for this load; defaults to the production agent dir. */
  store?: ConfigStore;
  /** Environment view for credential resolution; defaults to the store's env. */
  env?: ConfigEnvironment;
}

interface SessionDependencies {
  readonly catalog: ProviderCatalog;
  readonly store: ConfigStore;
  readonly env: ConfigEnvironment;
  readonly pageFetcher: PageFetcher;
  readonly interceptors: InterceptorChain;
  readonly contentCache: ContentCache | null;
}

/** One extension load, exposing its immutable services and live bindings. */
export class WebboxSession {
  readonly catalog: ProviderCatalog;
  readonly store: ConfigStore;
  readonly env: ConfigEnvironment;
  readonly pageFetcher: PageFetcher;
  readonly interceptors: InterceptorChain;
  readonly contentCache: ContentCache | null;
  /** The tool set this load registered. Fixed for the life of the load. */
  readonly scope: ToolScope;

  #providers: SessionProviders;
  readonly #schemaRefreshers: Array<() => void> = [];

  constructor(dependencies: SessionDependencies, scope: ToolScope) {
    this.catalog = dependencies.catalog;
    this.store = dependencies.store;
    this.env = dependencies.env;
    this.pageFetcher = dependencies.pageFetcher;
    this.interceptors = dependencies.interceptors;
    this.contentCache = dependencies.contentCache;
    this.scope = scope;
    this.#providers = bindingsOf(scope);
  }

  /**
   * The provider behind each tool; a same-set save updates this.
   *
   * @returns The live provider bindings by capability.
   */
  get providers(): SessionProviders {
    return this.#providers;
  }

  /**
   * Registers a schema-bearing tool refresh callback (used after same-set
   * saves).
   *
   * @param refresh - Rebuilds and re-registers one tool definition.
   */
  addSchemaRefresh(refresh: () => void): void {
    this.#schemaRefreshers.push(refresh);
  }

  /**
   * Compares this load with the slots a config resolves to.
   *
   * @param next - The slots resolved from a config.
   * @returns Whether the tool set or any live binding would change.
   */
  sessionChange(next: ToolScope): SessionChange {
    return diffSession(this.scope, this.#providers, next);
  }

  /**
   * Applies a saved config to the running session when the tool set allows it.
   *
   * The tool set is fixed at load: a config that enables or disables a tool
   * leaves the session untouched until the next load. A same-set save updates
   * the bindings and refreshes registered schemas together.
   *
   * @param next - The saved config.
   * @returns What the saved config changed relative to this load.
   */
  applySavedConfig(next: WebToolsConfig): SessionChange {
    const nextScope = resolveToolScope(this.catalog, next);
    const change = this.sessionChange(nextScope);
    if (change.toolsChanged) return change;

    this.#providers = bindingsOf(nextScope);
    for (const refresh of this.#schemaRefreshers) refresh();
    return change;
  }
}

/**
 * Creates the session for one extension load.
 *
 * @param catalog - The providers this load found.
 * @param config - The config on disk at load time.
 * @param options - The interceptor chain to consult, and the fetcher to lend
 *   (the system one by default).
 * @returns The session, with the tool set and bindings the config asks for.
 */
export function createSession(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: SessionOptions,
): WebboxSession {
  const scope = resolveToolScope(catalog, config);
  const store = options.store ?? createConfigStore({ env: options.env });
  const env = options.env ?? store.env;
  const cacheSettings = resolveCacheSettings(config, store.paths.rootDir);
  const contentCache =
    options.contentCache !== undefined
      ? options.contentCache
      : cacheSettings.enabled
        ? createContentCache(cacheSettings)
        : null;
  return new WebboxSession(
    {
      catalog,
      store,
      env,
      pageFetcher:
        options.pageFetcher ??
        createSystemPageFetcher(proxySettingsFor(config).fetch, resolveMaxDownloadSize(config)),
      interceptors: options.interceptors,
      contentCache,
    },
    scope,
  );
}
