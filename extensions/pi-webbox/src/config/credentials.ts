/**
 * Credentials and base URLs as the config and the environment supply them: what
 * one provider's declared `connection` resolves to, and which tier answered.
 *
 * Key = the declared env vars, in order → `apiKeys[name]`
 * Url = the declared env vars, in order → `baseUrls[name]` → its declared default
 *
 * The config is passed in, never read here. The shape of a `baseUrls` entry is
 * `base-urls.ts`.
 */

import { findProvider } from "#src/catalog/registry.ts";
import type { ProviderCatalog, ProviderTool } from "#src/catalog/types.ts";
import { isHttpUrl } from "#src/support/base-url.ts";

import { baseUrlDeclarationFor, isBaseUrlsByCapability, ownBaseUrl } from "./base-urls.ts";
import type { WebToolsConfig } from "./schema.ts";

/** Where a resolved credential or base URL came from; `unset` means nowhere. */
export type ValueSource = "env" | "config" | "default" | "unset";

/** Why a resolved value cannot be used, when it is present but unusable. */
export type ValueProblem = "invalidUrl";

/** A resolved value together with the tier that supplied it. */
export interface ResolvedValue {
  value?: string;
  source: ValueSource;
  /** The variable that supplied the value, when the environment won. */
  envVar?: string;
  /** Present when the winning value exists but cannot be used as it stands. */
  problem?: ValueProblem;
}

/** A non-blank value, and the declared variable that held it. */
interface EnvValue {
  value: string;
  envVar: string;
}

/**
 * The first non-blank value among the declared environment variables.
 *
 * @param names - The variables to read, in declaration order.
 * @returns The value and the variable that held it, if one is set.
 */
function envValue(names: readonly string[] | undefined): EnvValue | undefined {
  for (const name of names ?? []) {
    const value = process.env[name]?.trim();
    if (value) return { value, envVar: name };
  }
  return undefined;
}

/**
 * Reads one provider's entry from a per-provider map.
 *
 * Own properties only: a name like `constructor` must not resolve to something
 * inherited from `Object.prototype`.
 *
 * @param map - The config map, if present.
 * @param name - The provider name.
 * @returns The configured value, or `undefined`.
 */
function ownValue(map: Record<string, string> | undefined, name: string): string | undefined {
  if (!map || !Object.hasOwn(map, name)) return undefined;
  return map[name];
}

/**
 * Resolves a provider's API key and names the tier that supplied it.
 *
 * A provider that declares no API key never resolves one: nothing is injected
 * into it, so it cannot accidentally pick up another provider's key.
 *
 * @param catalog - The providers this session loaded.
 * @param providerName - The provider to resolve for.
 * @param config - The parsed config.
 * @returns The key and its source (`unset` for an unknown or keyless provider).
 */
export function resolveApiKey(
  catalog: ProviderCatalog,
  providerName: string,
  config: WebToolsConfig,
): ResolvedValue {
  const declared = findProvider(catalog, providerName)?.connection?.apiKey;
  if (!declared) return { source: "unset" };

  const envKey = envValue(declared.env);
  if (envKey) return { ...envKey, source: "env" };

  const configKey = ownValue(config.apiKeys, providerName)?.trim();
  if (configKey) return { value: configKey, source: "config" };

  return { source: "unset" };
}

/**
 * Resolves a provider's base URL for one scope and names the tier that
 * supplied it: the declared env vars, then `baseUrls[name]`, then the declared
 * default. A provider — or a single capability of a split provider — that
 * declares no base URL at all resolves to `unset`.
 *
 * @param catalog - The providers this session loaded.
 * @param providerName - The provider to resolve for.
 * @param config - The parsed config.
 * @param scope - The capability to resolve for, or `undefined` for the provider's own.
 * @returns The URL and its source.
 */
export function resolveBaseUrl(
  catalog: ProviderCatalog,
  providerName: string,
  config: WebToolsConfig,
  scope: ProviderTool | undefined,
): ResolvedValue {
  const spec = findProvider(catalog, providerName)?.connection?.baseUrl;
  const declared = baseUrlDeclarationFor(spec, scope);
  if (!declared) return { source: "unset" };

  const envUrl = envValue(declared.env);
  if (envUrl) return describeUrl(envUrl.value, "env", envUrl.envVar);

  const split = spec !== undefined && isBaseUrlsByCapability(spec);
  const configUrl = ownBaseUrl(config, providerName, scope, split)?.trim();
  if (configUrl) return describeUrl(configUrl, "config");

  if (declared.default) return describeUrl(declared.default, "default");
  return { value: undefined, source: "unset" };
}

/**
 * Attaches the tier to a resolved base URL and says whether it is usable. An
 * unusable value keeps its source instead of falling through to the next tier:
 * a typo in a variable must not silently activate a different endpoint.
 *
 * @param value - The value the tier supplied.
 * @param source - The tier that supplied it.
 * @param envVar - The variable that held it, when the environment won.
 * @returns The resolved value with any problem recorded.
 */
function describeUrl(value: string, source: ValueSource, envVar?: string): ResolvedValue {
  const origin = { source, ...(envVar ? { envVar } : {}) };
  // An unusable value is not handed on: what the caller needs is that the tier
  // supplied something broken, not the broken thing itself.
  if (!isHttpUrl(value)) return { ...origin, problem: "invalidUrl" };
  return { value, ...origin };
}

/** Whatever a provider's declaration needs, resolved: the input to readiness. */
export interface ResolvedConnection {
  apiKey: ResolvedValue;
  baseUrl: ResolvedValue;
}

/**
 * Resolves both declared fields for one provider and one scope, once.
 * Every consumer that needs more than one of them — the adapter, readiness,
 * `/webbox status` — reads this snapshot instead of re-resolving, so they cannot
 * disagree.
 *
 * @param catalog - The providers this session loaded.
 * @param providerName - The provider to resolve for.
 * @param config - The parsed config.
 * @param scope - The capability being resolved for, or `undefined` for the provider's own.
 * @returns The resolved key and base URL, each with its source.
 */
export function resolveConnection(
  catalog: ProviderCatalog,
  providerName: string,
  config: WebToolsConfig,
  scope: ProviderTool | undefined,
): ResolvedConnection {
  return {
    apiKey: resolveApiKey(catalog, providerName, config),
    baseUrl: resolveBaseUrl(catalog, providerName, config, scope),
  };
}
