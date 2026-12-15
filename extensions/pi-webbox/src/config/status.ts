/**
 * The `/webbox status` facts: the scope the per-tool lines show, and one row per
 * provider that declares a connection or provider options.
 *
 * Built from the same provider snapshots the tools use, so the report cannot
 * disagree with what the next call would do. Raw values: masking stays with the
 * renderer.
 */

import type { ProviderCatalog, ProviderTool } from "#src/catalog/types.ts";

import {
  resolveProvider,
  type ProviderReadiness,
  type ResolvedValue,
} from "./provider-resolution.ts";
import type { WebToolsConfig } from "./schema.ts";
import { resolveToolScope, type ToolScope } from "./slots.ts";

/** What `/webbox status` reports about the configured providers. */
export interface ProviderStatus {
  /** Every slot as a scope: what the next load would register. */
  scope: ToolScope;
  providers: ProviderStatusRow[];
}

/** One base URL a provider declares, and the capability it is used by. */
export interface ProviderBaseUrl {
  /** Set when the provider splits its URLs by capability. */
  tool?: ProviderTool;
  value: ResolvedValue;
}

/** One declared provider option, resolved for display. */
export interface ProviderOptionStatus {
  name: string;
  value: ResolvedValue;
}

/** One provider's declared connection and options, resolved for display. */
export interface ProviderStatusRow extends ProviderReadiness {
  name: string;
  apiKey?: ResolvedValue;
  /** One entry per capability the declaration gives a URL to. */
  baseUrls?: ProviderBaseUrl[];
  /** One entry per option the provider declares. */
  options?: ProviderOptionStatus[];
}

/**
 * The facts `/webbox status` reports.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @param env - Environment view to read; defaults to `process.env`.
 * @returns The scope and one row per provider that declares a connection or options.
 */
export function providerStatus(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProviderStatus {
  const scope = resolveToolScope(catalog, config);
  const providers = catalog.metas.flatMap((meta) => {
    if (!meta.connection && !meta.options) return [];
    const snapshot = resolveProvider(meta, config, env);
    const options = snapshot.options.map(({ name, value }) => ({ name, value }));
    return [
      {
        name: meta.name,
        ready: snapshot.readinessAll.ready,
        missing: snapshot.readinessAll.missing,
        ...(meta.connection?.apiKey ? { apiKey: snapshot.apiKey } : {}),
        ...(meta.connection?.baseUrl
          ? {
              baseUrls: snapshot.baseUrls.map(({ tool, value }) =>
                tool ? { tool, value } : { value },
              ),
            }
          : {}),
        ...(options.length > 0 ? { options } : {}),
      },
    ];
  });
  return { scope, providers };
}
