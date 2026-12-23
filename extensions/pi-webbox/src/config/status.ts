/**
 * The `/webbox status` facts: the scope the per-tool lines show, and the
 * resolved snapshots of providers that declare a connection or options.
 *
 * Built from the same provider snapshots the tools use, so the report cannot
 * disagree with what the next call would do. Raw values: masking stays with the
 * renderer.
 */

import type { ProviderCatalog } from "#src/catalog/types.ts";

import type { ConfigEnvironment } from "./config.ts";
import { resolveProvider, type ResolvedProvider } from "./provider-resolution.ts";
import type { WebToolsConfig } from "./schema.ts";
import { resolveToolScope, type ToolScope } from "./slots.ts";

/** What `/webbox status` reports about the configured providers. */
export interface ProviderStatus {
  /** Every slot as a scope: what the next load would register. */
  scope: ToolScope;
  /** One snapshot per provider that declares a connection or options. */
  providers: ResolvedProvider[];
  /** Every catalog provider's snapshot, including providers with no row. */
  snapshots: ReadonlyMap<string, ResolvedProvider>;
}

/**
 * The facts `/webbox status` reports.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @param env - Environment view to read; defaults to `process.env`.
 * @returns The scope and one snapshot per provider that declares a connection or options.
 */
export function providerStatus(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  env: ConfigEnvironment = process.env,
): ProviderStatus {
  const scope = resolveToolScope(catalog, config);
  const snapshots = new Map<string, ResolvedProvider>();
  const providers: ResolvedProvider[] = [];
  for (const meta of catalog.metas) {
    const snapshot = resolveProvider(meta, config, env);
    snapshots.set(meta.name, snapshot);
    if (meta.connection || meta.options) providers.push(snapshot);
  }
  return { scope, providers, snapshots };
}
