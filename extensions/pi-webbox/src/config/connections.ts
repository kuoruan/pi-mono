/**
 * The connections: what a provider's declared `connection` resolves to, and
 * whether that is enough to run it.
 *
 * Key = the declared env vars, in order → `apiKeys[name]`
 * Url = the declared env vars, in order → `baseUrls[name]` → its declared default
 *
 * One declaration (`ProviderMeta.connection`) feeds the resolver, `/webbox`'s
 * prompts, the picker's readiness marker, `/webbox status` and the pre-call check, so
 * none of them can drift. The config is passed in, never read here.
 */

import { findProvider } from "#src/catalog/registry.ts";
import type { ProviderCatalog, ProviderMeta } from "#src/catalog/types.ts";
import { isHttpUrl } from "#src/support/base-url.ts";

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

/** A declared requirement with nothing usable to satisfy it. */
export interface ProviderRequirement {
  field: "apiKey" | "baseUrl";
  /** The environment variables that would have satisfied it. */
  env: readonly string[];
  /** Set when a value exists but is unusable, rather than being absent. */
  problem?: ValueProblem;
}

/** Whether a provider can be used as configured, and what it is missing. */
export interface ProviderReadiness {
  ready: boolean;
  missing: ProviderRequirement[];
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
 * Resolves a provider's base URL and names the tier that supplied it: the
 * declared env vars, then `baseUrls[name]`, then the declared default. A
 * provider that declares no base URL resolves to `unset`.
 *
 * @param catalog - The providers this session loaded.
 * @param providerName - The provider to resolve for.
 * @param config - The parsed config.
 * @returns The URL and its source.
 */
export function resolveBaseUrl(
  catalog: ProviderCatalog,
  providerName: string,
  config: WebToolsConfig,
): ResolvedValue {
  const declared = findProvider(catalog, providerName)?.connection?.baseUrl;
  if (!declared) return { source: "unset" };

  const envUrl = envValue(declared.env);
  if (envUrl) return describeUrl(envUrl.value, "env", envUrl.envVar);

  const configUrl = ownValue(config.baseUrls, providerName)?.trim();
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
 * Resolves both declared fields for one provider, once. Every consumer that
 * needs more than one of them — the adapter, readiness, `/webbox status` — reads this
 * snapshot instead of re-resolving, so they cannot disagree.
 *
 * @param catalog - The providers this session loaded.
 * @param providerName - The provider to resolve for.
 * @param config - The parsed config.
 * @returns The resolved key and base URL, each with its source.
 */
export function resolveConnection(
  catalog: ProviderCatalog,
  providerName: string,
  config: WebToolsConfig,
): ResolvedConnection {
  return {
    apiKey: resolveApiKey(catalog, providerName, config),
    baseUrl: resolveBaseUrl(catalog, providerName, config),
  };
}

/**
 * Whether a provider has everything its declaration requires. A declared
 * default satisfies a required base URL — "the user has not typed a URL" is not
 * the same as "unusable".
 *
 * @param catalog - The providers this session loaded.
 * @param meta - The provider metadata.
 * @param config - The parsed config.
 * @returns Whether it is ready, and the requirements nothing satisfies.
 */
export function providerReadiness(
  catalog: ProviderCatalog,
  meta: ProviderMeta,
  config: WebToolsConfig,
): ProviderReadiness {
  return readinessFromResolved(meta, resolveConnection(catalog, meta.name, config));
}

/**
 * Whether a provider is ready, given a connection that was already resolved.
 * The one implementation of readiness: callers holding a snapshot (a tool call,
 * `/webbox status`) use it directly instead of resolving the same fields again.
 *
 * @param meta - The provider metadata.
 * @param connection - Its resolved key and base URL.
 * @returns Whether it is ready, and the requirements nothing satisfies.
 */
export function readinessFromResolved(
  meta: ProviderMeta,
  connection: ResolvedConnection,
): ProviderReadiness {
  const missing: ProviderRequirement[] = [];
  const declaredKey = meta.connection?.apiKey;
  if (declaredKey?.required && !connection.apiKey.value) {
    missing.push({ field: "apiKey", env: declaredKey.env ?? [] });
  }
  // A base URL that is set but unusable blocks the provider whether or not the
  // field is required: `required` decides whether it may be absent, not whether
  // a broken value is acceptable.
  const declaredUrl = meta.connection?.baseUrl;
  if (declaredUrl) {
    const resolvedUrl = connection.baseUrl;
    if (resolvedUrl.problem) {
      missing.push({ field: "baseUrl", env: declaredUrl.env ?? [], problem: resolvedUrl.problem });
    } else if (!resolvedUrl.value && declaredUrl.required) {
      missing.push({ field: "baseUrl", env: declaredUrl.env ?? [] });
    }
  }
  return { ready: missing.length === 0, missing };
}

/**
 * What a requirement is missing, in the words a list can show. `/webbox status` and the
 * picker both list requirements, so they share this noun; the tool's error
 * message is a sentence and phrases the same fact its own way.
 *
 * @param requirement - The unmet requirement.
 * @returns The noun for the missing field.
 */
export function requirementNoun(requirement: ProviderRequirement): string {
  if (requirement.problem) return "valid base URL";
  return requirement.field === "apiKey" ? "API key" : "base URL";
}

/**
 * The error a tool raises before it calls a provider that is not set up. Names
 * the declared environment variables, never a value.
 *
 * @param providerName - The provider that cannot run.
 * @param missing - What it is missing.
 * @returns The message the tool call fails with.
 */
export function missingRequirementMessage(
  providerName: string,
  missing: readonly ProviderRequirement[],
): string {
  const describe = (requirement: ProviderRequirement) => {
    if (requirement.problem) return "a valid http(s) base URL";
    const what = requirement.field === "apiKey" ? "an API key" : "a base URL";
    const where = requirement.env.length > 0 ? ` (set ${requirement.env.join(" or ")})` : "";
    return `${what}${where}`;
  };
  return `Provider "${providerName}" needs ${missing.map(describe).join(" and ")}. Run /webbox config to configure it.`;
}
