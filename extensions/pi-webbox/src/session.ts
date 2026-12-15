/**
 * One extension load: the catalog it built, the tools it registered and the
 * provider each of those tools is bound to.
 *
 * Registration has no undo, so a `/webbox` save can ask for a different tool
 * set than the session has. The session records what was actually applied, and
 * the tools and their schema read the binding from here. A save that keeps the
 * tool set updates it in place; a save that changes the set does not, and
 * `/webbox status` prints the applied and pending state.
 */

import {
  type ContentCache,
  createContentCache,
  resolveCacheSettings,
} from "#src/cache/content-cache.ts";
import type { PageFetcher, ProviderCatalog, ProviderTool } from "#src/catalog/types.ts";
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
export type SessionProviders = Partial<Record<ProviderTool, ActiveProvider>>;

export interface WebboxSession {
  readonly catalog: ProviderCatalog;
  /**
   * The one way this load reaches the network. Carried rather than imported, so
   * a load — or a test — can hand every provider its own transports.
   */
  readonly pageFetcher: PageFetcher;
  /**
   * The interceptor chain this load built. A value, like the catalog: a second
   * load cannot change which specialists the first one consults.
   */
  readonly interceptors: InterceptorChain;
  /** Persistent content cache when enabled for this load, otherwise null. */
  readonly contentCache: ContentCache | null;
  /** The tool set this load registered. Fixed for the life of the load. */
  readonly scope: ToolScope;
  /** The provider behind each tool; a same-set save updates this. */
  providers: SessionProviders;
}

/**
 * The session resolves the slots once, and every later question — which tool is
 * enabled, which provider backs it — is answered from that one result.
 *
 * @param scope - The resolved slots.
 * @returns The provider behind each slot that has one.
 */
export function bindingsOf(scope: ToolScope): SessionProviders {
  const bindings: SessionProviders = {};
  for (const tool of PROVIDER_TOOLS) bindings[tool] = activeProviderOf(scope[tool]);
  return bindings;
}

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
 * Compares one load with the slots a config resolves to, keeping tool-set
 * changes and binding changes apart: a save that only moves a binding applies now, and one that
 * changes the tool set does not. The overview, `/webbox status` and the
 * `/webbox` save path all report from this, so the rule lives in one place.
 *
 * @param session - The load in effect.
 * @param next - The slots the config on disk resolves to.
 * @returns Whether the tool set changes, and whether a binding does.
 */
export function sessionChange(session: WebboxSession, next: ToolScope): SessionChange {
  return {
    toolsChanged: PROVIDER_TOOLS.some(
      (tool) => isSlotEnabled(session.scope[tool]) !== isSlotEnabled(next[tool]),
    ),
    // A slot that stays off has no provider to compare, so it cannot move one.
    // Compare the whole chain: changing only a fallback entry is a binding change.
    bindingsChanged: PROVIDER_TOOLS.some(
      (tool) =>
        isSlotEnabled(next[tool]) &&
        providerChainOf(activeProviderOf(next[tool])).join("\0") !==
          providerChainOf(session.providers[tool]).join("\0"),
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
  const cacheSettings = resolveCacheSettings(config);
  const contentCache =
    options.contentCache !== undefined
      ? options.contentCache
      : cacheSettings.enabled
        ? createContentCache(cacheSettings)
        : null;
  return {
    catalog,
    pageFetcher: options.pageFetcher ?? createSystemPageFetcher(proxySettingsFor(config).fetch),
    interceptors: options.interceptors,
    contentCache,
    scope,
    providers: bindingsOf(scope),
  };
}

/**
 * Moves a running session's bindings to a saved config. The registered tool set
 * cannot change, so a caller must only reach here when the set is unchanged.
 *
 * @param session - The session to update.
 * @param config - The config that was just written.
 */
export function bindSession(session: WebboxSession, config: WebToolsConfig): void {
  session.providers = bindingsOf(resolveToolScope(session.catalog, config));
}
