/**
 * The `/webbox status` facts: the scope those rows describe and one row per provider
 * that declares a connection.
 *
 * The rows and the scope come from the same resolutions the tools use, so the
 * report cannot disagree with what the next call would do. Raw values: masking
 * stays with the renderer.
 */

import type { ProviderCatalog } from "#src/catalog/types.ts";

import {
  readinessFromResolved,
  resolveConnection,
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

/** One provider's declared connection, resolved for display. */
export interface ProviderStatusRow extends ProviderReadiness {
  name: string;
  apiKey?: ResolvedValue;
  baseUrl?: ResolvedValue;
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
    const connection = resolveConnection(catalog, meta.name, config);
    return [
      {
        name: meta.name,
        ...readinessFromResolved(meta, connection),
        ...(meta.connection.apiKey ? { apiKey: connection.apiKey } : {}),
        ...(meta.connection.baseUrl ? { baseUrl: connection.baseUrl } : {}),
      },
    ];
  });

  return { scope, providers };
}
