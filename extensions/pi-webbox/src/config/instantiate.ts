/**
 * Instantiating a provider: the adapter for the provider a call resolved to,
 * the per-call `provider` override `web_search` offers, and the readiness gate
 * that runs before the adapter does.
 *
 * The name a call uses comes from the caller's binding (see `#src/session.ts`),
 * never from re-reading the file; an override targets another provider for that
 * one call without touching persisted state.
 */

import { buildProvider, findProvider, searchableProviderNames } from "#src/catalog/registry.ts";
import type {
  FetchProvider,
  PageFetcher,
  ProviderAdapter,
  ProviderCatalog,
  ProviderCredentials,
  ProviderTool,
  SearchProvider,
} from "#src/catalog/types.ts";

import {
  baseUrlScopes,
  missingRequirementMessage,
  providerReadiness,
  readinessFromResolved,
  resolveBaseUrl,
  resolveConnection,
  type ResolvedConnection,
} from "./connections.ts";
import { hasConfiguredHeaders, resolveProviderHeaders } from "./headers.ts";
import type { WebToolsConfig } from "./schema.ts";
import type { ActiveProvider } from "./slots.ts";

/** The names advertised to the model, plus the provider `search` resolves to. */
export interface VisibleProviderNames {
  active: ActiveProvider;
  names: string[];
}

/**
 * The names `web_search`'s per-call `provider` may take: the search slot's
 * provider first, then every other usable search provider. Empty when nothing
 * in the catalog can search — the parameter is then left out entirely.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @param active - The provider `web_search` is bound to in this session; the
 *   caller passes the binding, so the enum can never disagree with the call.
 * @returns The active provider and the names to advertise.
 */
export function getVisibleProviderNames(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  active: ActiveProvider,
): VisibleProviderNames {
  // Candidates come from the file (that is where credentials live); the active
  // provider and its tier come from the caller's session record, so the schema
  // and the next call cannot disagree.
  const configured = catalog.metas
    // A provider is offered only if it declares search and its declaration is
    // satisfied: choosing one must never depend on building an adapter.
    .filter(
      (meta) =>
        meta.capabilities.search && providerReadiness(catalog, meta, config, "search").ready,
    )
    .map((meta) => meta.name);

  // Only a provider that can actually search is offered, including the
  // configured one: a fetch-only module in the search slot is reported by
  // `/webbox status`, not smuggled into the enum. No candidates leaves the parameter
  // out entirely (an empty literal union would be unusable).
  const activeIsUsable = catalog.metas.some(
    (meta) => meta.name === active.name && meta.capabilities.search,
  );
  const names = configured.filter((name) => name !== active.name);
  if (activeIsUsable) names.unshift(active.name);
  return { active, names };
}

/**
 * The `provider` parameter's description: what it overrides, which names it
 * accepts, and what a call does when the named provider is not set up.
 *
 * @param names - The selectable provider names, active one first.
 * @param active - The provider `web_search` is bound to in this session.
 * @returns The description text for the tool schema.
 */
export function providerSelectionDescription(
  names: readonly string[],
  active: ActiveProvider,
): string {
  return (
    "Search provider to use for this call only, overriding the provider configured for web_search via /webbox. " +
    `Configured providers: ${names.join(", ")}. Default provider: ${active.name} (source: ${active.source}). ` +
    "Omit to use the configured provider. The named provider must have its API key/URL configured or the call throws."
  );
}

/**
 * Rejects a name `web_search`'s per-call `provider` cannot take: unknown, or
 * known but unable to search.
 *
 * @param catalog - The providers this session loaded.
 * @param name - The name to check.
 * @throws Error naming the rejected provider and the search-capable alternatives.
 */
export function assertKnownProvider(catalog: ProviderCatalog, name: string): void {
  const meta = findProvider(catalog, name);
  if (meta?.capabilities.search) return;
  const names = searchableProviderNames(catalog);
  throw new Error(`Unknown web_search provider: "${name}". Valid providers: ${names.join(", ")}`);
}

/** What one call needs from the selection layer. */
export interface InstantiateOptions<T extends ProviderTool = ProviderTool> {
  /** The slot whose capability the provider must have. */
  tool: T;
  /** The provider this tool was registered with. */
  bound?: string;
  /** The per-call `provider` override; `web_search` only. */
  override?: string;
  /** The page fetcher this load lends a provider that fetches pages. */
  pageFetcher?: PageFetcher;
}

/**
 * Builds the adapter for a tool, for the provider its caller bound to it.
 * `override` targets another provider for one search call without touching
 * persisted state.
 *
 * Credentials are always read under the chosen name, a missing declared
 * requirement fails here (before the adapter runs, so the message names the
 * environment variable), and a provider that lacks the slot's capability fails
 * here rather than inside the provider.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @param options - The slot, its binding or override, and the load's page fetcher.
 * @returns The resolved name and its adapter.
 * @throws Error for an unknown override, a missing requirement, or a provider
 *   that lacks the slot's capability.
 */
export function instantiateProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: InstantiateOptions<"search">,
): InstantiatedProvider<SearchProvider>;
export function instantiateProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: InstantiateOptions<"fetch">,
): InstantiatedProvider<FetchProvider>;
export function instantiateProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  { tool, bound, override, pageFetcher }: InstantiateOptions,
): InstantiatedProvider<ProviderAdapter> {
  let providerName: string;
  if (override !== undefined) {
    assertKnownProvider(catalog, override);
    providerName = override;
  } else if (bound !== undefined) {
    providerName = bound;
  } else {
    // The binding comes from whoever registered the tool: a save that changes
    // the tool set does not apply until the next load, and until then a
    // registered tool keeps the provider it was registered with. No binding
    // means the caller has no business running the tool.
    throw new Error(`No ${tool} provider is bound to this tool.`);
  }

  const meta = findProvider(catalog, providerName);
  // Every registered tool's slot names a provider that can serve it (ADR 0002),
  // so this is a contract guard rather than a user-facing path.
  if (meta && !meta.capabilities[tool]) {
    throw new Error(`Provider "${providerName}" cannot ${tool}`);
  }

  // One resolution for the whole call. An unusable base URL is never injected:
  // it keeps its source for the report, and the provider is refused below.
  const connection = resolveConnection(catalog, providerName, config, tool);
  if (meta) {
    // A declared requirement gates the provider's own API, so it is checked
    // before the provider is called, with the message naming the variable.
    const readiness = readinessFromResolved(meta, connection, tool);
    if (!readiness.ready) {
      throw new Error(missingRequirementMessage(providerName, readiness.missing));
    }
  }

  // Headers resolve whether or not a requirement is declared: a provider that
  // needs no key can still be reached through an authenticating proxy.
  const resolvedHeaders = resolveProviderHeaders(config, providerName).headers;
  const headers = hasConfiguredHeaders(resolvedHeaders) ? resolvedHeaders : undefined;
  const provider = buildProvider(
    catalog,
    providerName,
    {
      apiKey: connection.apiKey.value,
      baseUrl: connection.baseUrl.problem ? undefined : connection.baseUrl.value,
      baseUrls: resolveEveryBaseUrl(catalog, config, providerName, meta, tool, connection),
      headers,
    },
    pageFetcher,
  );
  return { providerName, provider };
}

/**
 * Every base URL a provider declares, keyed by capability, for an adapter that
 * serves both tools from one instance: the call's own URL is already resolved,
 * the other ones are resolved here rather than inside the adapter.
 *
 * Only a split declaration has anything to add — the single-object form is one
 * URL, and `baseUrl` already carries it.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @param providerName - The provider being built.
 * @param meta - Its metadata, when the catalog has it.
 * @param tool - The capability this call resolves for.
 * @param connection - The already-resolved snapshot for that capability.
 * @returns The URLs by capability, or `undefined` when there is nothing to add.
 */
function resolveEveryBaseUrl(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  providerName: string,
  meta: ReturnType<typeof findProvider>,
  tool: ProviderTool,
  connection: ResolvedConnection,
): ProviderCredentials["baseUrls"] {
  const scopes = baseUrlScopes(meta?.connection?.baseUrl).filter(
    (scope): scope is ProviderTool => scope !== undefined,
  );
  if (scopes.length === 0) return undefined;

  const baseUrls: Partial<Record<ProviderTool, string>> = {};
  for (const scope of scopes) {
    const resolved =
      scope === tool ? connection.baseUrl : resolveBaseUrl(catalog, providerName, config, scope);
    if (resolved.value) baseUrls[scope] = resolved.value;
  }
  return baseUrls;
}

/** The provider a call resolved to, and its adapter. */
export interface InstantiatedProvider<T extends ProviderAdapter = ProviderAdapter> {
  providerName: string;
  provider: T;
}
