/**
 * The `/webbox status` facts: the scope the per-tool lines show, and one row per
 * provider that declares a connection.
 *
 * The scope and the rows come from the same resolutions the tools use, so the
 * report cannot disagree with what the next call would do. Raw values: masking
 * stays with the renderer.
 */

import type { ProviderCatalog, ProviderTool } from "#src/catalog/types.ts";

import { baseUrlScopes } from "./base-urls.ts";
import { resolveConnection, type ResolvedValue } from "./credentials.ts";
import {
  missingRequirementsForScopes,
  readinessFromResolved,
  type ProviderReadiness,
} from "./readiness.ts";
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
 * The facts `/webbox status` reports.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @returns The scope and one row per provider that declares a connection.
 */
export function providerStatus(catalog: ProviderCatalog, config: WebToolsConfig): ProviderStatus {
  // One resolution per slot for both the scope and the rows: the report reads
  // what a load would, instead of asking the same question twice.
  const scope = resolveToolScope(catalog, config);

  // Only providers that declare a connection have anything to report. Each row
  // resolves one snapshot per scope — the provider's own, which carries the key
  // because it is declared once, plus one per URL a split declaration names — so
  // the report cannot disagree with the credentials the next call would use.
  const providers = catalog.metas.flatMap((meta) => {
    if (!meta.connection) return [];
    const own = resolveConnection(catalog, meta.name, config, undefined);
    const declared = baseUrlScopes(meta.connection.baseUrl).map((capability) => ({
      capability,
      connection:
        capability === undefined ? own : resolveConnection(catalog, meta.name, config, capability),
    }));
    // The aggregate rule is shared with the picker; what this row adds is the
    // snapshot it already resolved, so nothing is resolved twice.
    // The key phase asks for the provider's own scope, which `declared` holds
    // only for a shorthand declaration: `own` answers it either way.
    const connectionFor = (capability: ProviderTool | undefined) =>
      declared.find((entry) => entry.capability === capability)?.connection ?? own;
    const missing = missingRequirementsForScopes(meta, (capability) =>
      readinessFromResolved(meta, connectionFor(capability), capability),
    );
    return [
      {
        name: meta.name,
        ready: missing.length === 0,
        missing,
        ...(meta.connection.apiKey ? { apiKey: own.apiKey } : {}),
        ...(meta.connection.baseUrl
          ? {
              baseUrls: declared.map(({ capability, connection }) =>
                capability
                  ? { tool: capability, value: connection.baseUrl }
                  : { value: connection.baseUrl },
              ),
            }
          : {}),
      },
    ];
  });

  return { scope, providers };
}
