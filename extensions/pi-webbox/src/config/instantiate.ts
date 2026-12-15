/**
 * Instantiating a provider: the adapter for the provider a call resolved to,
 * the per-call `provider` parameter the tools offer, and the readiness
 * gate that runs before the adapter does.
 *
 * The name a call uses comes from the caller's binding (see `#src/session.ts`),
 * never from re-reading the file; a per-call provider targets another provider
 * for that one call without touching persisted state.
 */

import { buildProvider, findProvider, providerNamesFor } from "#src/catalog/registry.ts";
import type {
  AnswerProvider,
  FetchProvider,
  PageFetcher,
  ProviderAdapter,
  ProviderCatalog,
  ProviderTool,
  SearchProvider,
} from "#src/catalog/types.ts";

import { resolveConnection } from "./credentials.ts";
import { hasConfiguredHeaders, resolveProviderHeaders } from "./headers.ts";
import { proxySettingsFor } from "./proxy.ts";
import {
  missingRequirementMessage,
  providerReadiness,
  readinessFromResolved,
} from "./readiness.ts";
import type { WebToolsConfig } from "./schema.ts";
import type { ActiveProvider } from "./slots.ts";

/** The names advertised to the model, plus the provider the tool resolves to. */
export interface VisibleProviderNames {
  active: ActiveProvider;
  names: string[];
}

/**
 * The names a tool's per-call `provider` may take: the slot's provider first,
 * then every other usable provider for that capability. Empty when nothing in
 * the catalog can serve it — the parameter is then left out entirely.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @param active - The provider the calling tool is bound to in this session; the
 *   caller passes the binding, so the enum can never disagree with the call.
 * @param tool - The capability the per-call provider has to serve.
 * @returns The active provider and the names to advertise.
 */
export function getVisibleProviderNames(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  active: ActiveProvider,
  tool: ProviderTool,
): VisibleProviderNames {
  // Candidates come from the file (that is where credentials live); the active
  // provider and its tier come from the caller's session record, so the schema
  // and the next call cannot disagree.
  const configured = catalog.metas
    // A provider is offered only if it declares the capability and its
    // declaration is satisfied: choosing one must never depend on building an
    // adapter.
    .filter(
      (meta) => meta.capabilities[tool] && providerReadiness(catalog, meta, config, tool).ready,
    )
    .map((meta) => meta.name);

  // Including the configured one: a provider that cannot serve the slot is
  // reported by `/webbox status`, not smuggled into the enum. No candidates
  // leaves the parameter out entirely (an empty literal union would be unusable).
  const activeIsUsable = catalog.metas.some(
    (meta) => meta.name === active.name && meta.capabilities[tool],
  );
  const names = configured.filter((name) => name !== active.name);
  if (activeIsUsable) names.unshift(active.name);
  return { active, names };
}

/**
 * Rejects a name a per-call `provider` cannot take: unknown, or known but unable
 * to serve that capability.
 *
 * @param catalog - The providers this session loaded.
 * @param name - The name to check.
 * @param tool - The capability the call needs.
 * @throws Error naming the rejected provider and the alternatives that serve it.
 */
export function assertKnownProvider(
  catalog: ProviderCatalog,
  name: string,
  tool: ProviderTool,
): void {
  const meta = findProvider(catalog, name);
  if (meta?.capabilities[tool]) return;
  const names = providerNamesFor(catalog, tool);
  throw new Error(`Unknown web_${tool} provider: "${name}". Valid providers: ${names.join(", ")}`);
}

/** What one call needs from the selection layer. */
export interface InstantiateOptions<T extends ProviderTool = ProviderTool> {
  /** The slot whose capability the provider must have. */
  tool: T;
  /** The provider this tool was registered with. */
  bound?: string;
  /** The per-call `provider` parameter, on any tool. */
  override?: string;
  /** The page fetcher this load lends a provider that fetches pages. */
  pageFetcher?: PageFetcher;
}

/**
 * Builds the adapter for a tool, for the provider its caller bound to it.
 * `override` targets another provider for one call without touching persisted
 * state.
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
  options: InstantiateOptions<"answer">,
): InstantiatedProvider<AnswerProvider>;
export function instantiateProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  { tool, bound, override, pageFetcher }: InstantiateOptions,
): InstantiatedProvider<ProviderAdapter> {
  let providerName: string;
  if (override !== undefined) {
    assertKnownProvider(catalog, override, tool);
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
      headers,
    },
    {
      pageFetcher,
      // The provider's own endpoint, not the pages it reads: the `api` and
      // `fetch` paths can
      // leave through different proxies.
      proxy: proxySettingsFor(config).api,
    },
  );
  return { providerName, provider };
}

/** The provider a call resolved to, and its adapter. */
export interface InstantiatedProvider<T extends ProviderAdapter = ProviderAdapter> {
  providerName: string;
  provider: T;
}
