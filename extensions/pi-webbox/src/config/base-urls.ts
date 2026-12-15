/**
 * A provider's `baseUrl` declaration and the `baseUrls` entry that answers it:
 * which capabilities it gives a URL, how that entry is read, and the one rule
 * that writes it back. Read and write live together because they implement one
 * rule: a string is the shorthand for every capability, and a per-capability
 * object is honored only for a split declaration.
 */

import {
  type BaseUrlDeclaration,
  type BaseUrlsByCapability,
  type BaseUrlSpec,
  type ProviderTool,
} from "#src/catalog/types.ts";
import { PROVIDER_TOOLS } from "#src/constants.ts";
import { ownValue } from "#src/support/values.ts";

import type { WebToolsConfig } from "./schema.ts";

/** A declaration plus the capability it belongs to, when the provider splits URLs. */
export interface BaseUrlTarget {
  declaration: BaseUrlDeclaration;
  tool?: ProviderTool;
}

/**
 * The declaration one capability gets. `undefined` names the provider's own
 * declaration, the one a single-object shorthand gives every capability; a split
 * declaration has none, since each URL belongs to a capability.
 *
 * @param spec - The provider's declaration.
 * @param scope - The capability being resolved for, or `undefined` for the provider's own.
 * @returns The declaration and its capability, or `undefined` when there is none.
 */
export function baseUrlTargetFor(
  spec: BaseUrlSpec | undefined,
  scope: ProviderTool | undefined,
): BaseUrlTarget | undefined {
  if (!spec) return undefined;
  if (!isBaseUrlsByCapability(spec)) return { declaration: spec };
  if (scope === undefined) return undefined;
  const declaration = spec[scope];
  return declaration ? { declaration, tool: scope } : undefined;
}

/**
 * The declaration one capability gets, without its capability label.
 *
 * @param spec - The provider's declaration.
 * @param scope - The capability being resolved for, or `undefined` for the provider's own.
 * @returns The declaration for this scope, or `undefined` when it has none.
 */
export function baseUrlDeclarationFor(
  spec: BaseUrlSpec | undefined,
  scope: ProviderTool | undefined,
): BaseUrlDeclaration | undefined {
  return baseUrlTargetFor(spec, scope)?.declaration;
}

/**
 * Which capabilities a declaration gives a base URL to, in tool order.
 *
 * @param spec - The provider's declaration.
 * @returns The tools that declare a URL; every tool for the single-object shorthand.
 */
function declaredBaseUrlTools(spec: BaseUrlSpec | undefined): ProviderTool[] {
  return PROVIDER_TOOLS.filter((tool) => baseUrlDeclarationFor(spec, tool) !== undefined);
}

/**
 * The base URLs a declaration has, one entry per declaration: `undefined` for
 * the provider's own, a capability for each URL a split declaration names.
 * Every surface that lists or checks them enumerates this instead of deciding
 * the shorthand's shape again.
 *
 * @param spec - The provider's declaration.
 * @returns One scope per declared URL, in tool order.
 */
export function baseUrlScopes(spec: BaseUrlSpec | undefined): (ProviderTool | undefined)[] {
  if (!spec) return [];
  return isBaseUrlsByCapability(spec) ? declaredBaseUrlTools(spec) : [undefined];
}

/**
 * Whether a declaration splits its base URLs by capability. The single-object
 * shorthand answers `false`; a split declaration answers `true` even when it
 * gives only one capability a URL.
 *
 * @param spec - The provider's declaration.
 * @returns True for the per-capability form.
 */
export function isBaseUrlsByCapability(spec: BaseUrlSpec): spec is BaseUrlsByCapability {
  return !("required" in spec);
}

/** What `baseUrls.<name>` holds: one URL, or one per capability. */
export type ConfiguredBaseUrl = NonNullable<WebToolsConfig["baseUrls"]>[string];

/**
 * Reads one provider's `baseUrls` entry, own property only: a name like
 * `constructor` must resolve from the file, not from `Object.prototype`.
 *
 * @param config - The parsed config.
 * @param name - The provider name.
 * @returns The stored entry, or `undefined`.
 */
export function configuredBaseUrlEntry(
  config: WebToolsConfig,
  name: string,
): ConfiguredBaseUrl | undefined {
  return ownValue(config.baseUrls, name);
}

/**
 * Reads the base URL a provider's config entry gives one scope. A string is the
 * shorthand: it answers for whichever capability asks. A per-capability object
 * is read only for a split declaration — the form is written for one, so
 * honoring it for the other would make the surfaces disagree about one file.
 *
 * @param config - The parsed config.
 * @param name - The provider name.
 * @param spec - The provider's declaration, which decides the entry shape.
 * @param scope - The capability being resolved for, or `undefined` for the provider's own.
 * @returns The configured URL, or `undefined`.
 */
export function configuredBaseUrlFor(
  config: WebToolsConfig,
  name: string,
  spec: BaseUrlSpec | undefined,
  scope: ProviderTool | undefined,
): string | undefined {
  const entry = configuredBaseUrlEntry(config, name);
  if (typeof entry === "string") return entry;
  if (!entry || !spec || !isBaseUrlsByCapability(spec) || scope === undefined) return undefined;
  return ownValue(entry, scope);
}

/**
 * Writes one answer to a provider's `baseUrls` entry, in the shape its
 * declaration asks for: a split declaration stores an object keyed by
 * capability, the shorthand stores the plain string.
 *
 * A string already stored for a split declaration answers for every capability
 * the provider declares, so it is broadcast first and the other capabilities
 * keep the URL they were using. `undefined` deletes, and an entry left with no
 * URL is dropped rather than kept as `{}`.
 *
 * @param entry - The provider's stored entry, as the file holds it.
 * @param spec - The provider's declaration.
 * @param tool - The capability being written for, or `undefined` for the provider's own URL.
 * @param value - The URL to store, or `undefined` to remove it.
 * @returns The entry to store, or `undefined` to remove the provider's entry.
 */
export function applyBaseUrlEdit(
  entry: ConfiguredBaseUrl | undefined,
  spec: BaseUrlSpec | undefined,
  tool: ProviderTool | undefined,
  value: string | undefined,
): ConfiguredBaseUrl | undefined {
  if (!spec || !isBaseUrlsByCapability(spec) || tool === undefined) return value;
  const perCapability: Record<string, string> =
    typeof entry === "string"
      ? Object.fromEntries(declaredBaseUrlTools(spec).map((declared) => [declared, entry]))
      : entry
        ? { ...entry }
        : {};
  if (value === undefined) delete perCapability[tool];
  else perCapability[tool] = value;
  return Object.keys(perCapability).length > 0 ? perCapability : undefined;
}
