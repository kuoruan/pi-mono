/**
 * The `/webbox status` facts: the scope those rows describe and one row per provider
 * that declares a connection.
 *
 * The rows and the scope come from the same resolutions the tools use, so the
 * report cannot disagree with what the next call would do. Raw values: masking
 * stays with the renderer.
 */

import type { ProviderCatalog, ProviderTool } from "#src/catalog/types.ts";

import {
  baseUrlScopes,
  providerReadinessForAll,
  resolveBaseUrl,
  resolveApiKey,
  type ProviderReadiness,
  type ResolvedValue,
} from "./connections.ts";
import type { WebToolsConfig } from "./schema.ts";
import { resolveToolScope, type ToolScope } from "./slots.ts";

/** What `/webbox status` reports about the configured providers. */
export interface ProviderStatus {
  /** The two slots as a scope: what the next load would register. */
  scope: ToolScope;
  providers: ProviderStatusRow[];
}

/** One base URL a provider declares, and the capability it is used by. */
export interface ProviderBaseUrl {
  /** Set when the provider splits its URLs by capability. */
  tool?: ProviderTool;
  value: ResolvedValue;
}

/** One provider's declared connection, resolved for display. */
export interface ProviderStatusRow extends ProviderReadiness {
  name: string;
  apiKey?: ResolvedValue;
  /** One entry per capability the declaration gives a URL to. */
  baseUrls?: ProviderBaseUrl[];
}

/**
 * The facts `/webbox status` reports, from the same rules the tools use. Raw
 * values: masking stays with the renderer.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @returns The scope and one row per provider that declares a connection.
 */
export function providerStatus(catalog: ProviderCatalog, config: WebToolsConfig): ProviderStatus {
  // One resolution per slot for both the scope and the rows: the report reads
  // what a load would, instead of asking the same question twice.
  const scope = resolveToolScope(catalog, config);

  // Only providers that declare a connection have anything to report, and each
  // row resolves both fields once — the same snapshot the tool path takes, so
  // the report cannot disagree with the credentials the next call would use.
  const providers = catalog.metas.flatMap((meta) => {
    if (!meta.connection) return [];
    // One row per declared URL: the shorthand declares one for the provider
    // itself, a split declaration one per capability, each naming its own.
    const baseUrls = baseUrlScopes(meta.connection.baseUrl).map((capability) => {
      const value = resolveBaseUrl(catalog, meta.name, config, capability);
      return capability ? { tool: capability, value } : { value };
    });
    return [
      {
        name: meta.name,
        ...providerReadinessForAll(catalog, meta, config),
        ...(meta.connection.apiKey ? { apiKey: resolveApiKey(catalog, meta.name, config) } : {}),
        ...(meta.connection.baseUrl ? { baseUrls } : {}),
      },
    ];
  });

  return { scope, providers };
}
