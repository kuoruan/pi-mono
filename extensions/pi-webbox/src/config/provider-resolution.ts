/**
 * One provider's declarations resolved against the config and environment.
 *
 * Precedence is fixed per field:
 *
 * - API key: declared env vars, then `apiKeys[provider]`
 * - Base URL: declared env vars, then `baseUrls[provider]` for the scope, then the declared default
 * - Option: declared env vars, then `options[provider][option]`, then the declared default
 *
 * A value that wins its tier but is unusable (an invalid URL) keeps its source
 * and blocks readiness instead of falling through to a lower tier. Every reader
 * — provider calls, `/webbox status`, `/webbox providers`, the picker — consumes
 * this snapshot, so none can disagree.
 */

import { findProvider } from "#src/catalog/registry.ts";
import type {
  ProviderCatalog,
  ProviderDefinition,
  ProviderHeaders,
  ProviderOptions,
  ProviderTool,
} from "#src/catalog/types.ts";
import { isHttpUrl } from "#src/support/url.ts";
import { firstEnvVar, ownValue } from "#src/support/values.ts";

import { baseUrlScopes, baseUrlTargetFor, configuredBaseUrlFor } from "./base-urls.ts";
import type { ConfigEnvironment } from "./config.ts";
import {
  hasConfiguredHeaders,
  resolveProviderHeaders,
  type ResolvedProviderHeaders,
} from "./headers.ts";
import type { WebToolsConfig } from "./schema.ts";

/** Where a resolved value came from; `unset` means nowhere. */
export type ValueSource = "env" | "config" | "default" | "unset";

/** Why a resolved value cannot be used, when it is present but unusable. */
export type ValueProblem = "invalidUrl";

type ResolvedOrigin =
  | { source: "env"; envVar: string }
  | { source: Exclude<ValueSource, "env" | "unset"> };

/** A resolved value together with the tier that supplied it. */
export type ResolvedValue =
  | { source: "unset"; value?: undefined; envVar?: undefined; problem?: undefined }
  | (ResolvedOrigin & { value: string; problem?: undefined })
  | (ResolvedOrigin & { value?: undefined; problem: ValueProblem });

/** A declared requirement with nothing usable to satisfy it. */
export interface ProviderRequirement {
  field: "apiKey" | "baseUrl";
  /** The capability the requirement belongs to, when the provider splits them. */
  tool?: ProviderTool;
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

/** A provider's resolved API key and base URL for one scope. */
export interface ResolvedConnection {
  apiKey: ResolvedValue;
  baseUrl: ResolvedValue;
}

/** One base URL a provider declares, and the capability it belongs to. */
export interface ResolvedBaseUrl {
  tool?: ProviderTool;
  value: ResolvedValue;
}

/** One declared provider option, resolved with its source. */
export interface ResolvedOption {
  name: string;
  value: ResolvedValue;
}

/** Every declared field of one provider, resolved once. */
export interface ResolvedProvider {
  definition: ProviderDefinition;
  apiKey: ResolvedValue;
  baseUrls: readonly ResolvedBaseUrl[];
  options: readonly ResolvedOption[];
  /** Resolved option values only, keyed by declared option name. */
  optionsValues: ProviderOptions;
  headers: ResolvedProviderHeaders;
  /** Resolved key and base URL for one capability (or the provider's own). */
  connection(scope: ProviderTool | undefined): ResolvedConnection;
  /** Readiness for one capability (or the provider's own declarations). */
  readiness(scope: ProviderTool | undefined): ProviderReadiness;
  /** Readiness across the provider's key and every declared base URL. */
  readonly readinessAll: ProviderReadiness;
}

const UNSET: ResolvedValue = { source: "unset" };

/**
 * Records a base URL with the origin that supplied it, or marks it invalid.
 *
 * @param value - The URL text that won its resolution tier.
 * @param origin - The tier and, for environment values, the variable name.
 * @returns The resolved value.
 */
function describeUrl(value: string, origin: ResolvedOrigin): ResolvedValue {
  if (!isHttpUrl(value)) return { ...origin, problem: "invalidUrl" };
  return { ...origin, value };
}

function resolveApiKey(
  definition: ProviderDefinition,
  config: WebToolsConfig,
  env: ConfigEnvironment,
): ResolvedValue {
  const declared = definition.connection?.apiKey;
  if (!declared) return UNSET;

  const envKey = firstEnvVar(declared.env, env);
  if (envKey) return { ...envKey, source: "env" };

  const configKey = ownValue(config.apiKeys, definition.name)?.trim();
  if (configKey) return { value: configKey, source: "config" };

  return UNSET;
}

function resolveBaseUrl(
  definition: ProviderDefinition,
  config: WebToolsConfig,
  scope: ProviderTool | undefined,
  env: ConfigEnvironment,
): ResolvedValue {
  const spec = definition.connection?.baseUrl;
  const target = baseUrlTargetFor(spec, scope);
  if (!target) return UNSET;
  const declared = target.declaration;

  const envUrl = firstEnvVar(declared.env, env);
  if (envUrl) return describeUrl(envUrl.value, { source: "env", envVar: envUrl.envVar });

  const configUrl = configuredBaseUrlFor(config, definition.name, spec, scope)?.trim();
  if (configUrl) return describeUrl(configUrl, { source: "config" });

  if (declared.default) return describeUrl(declared.default, { source: "default" });
  return UNSET;
}

function resolveProviderOption(
  definition: ProviderDefinition,
  optionName: string,
  config: WebToolsConfig,
  env: ConfigEnvironment,
): ResolvedValue {
  const declared = ownValue(definition.options, optionName);
  if (!declared) return UNSET;

  const envValue = firstEnvVar(declared.env, env);
  if (envValue) return { ...envValue, source: "env" };

  const configured = ownValue(ownValue(config.options, definition.name), optionName)?.trim();
  if (configured) return { value: configured, source: "config" };

  if (declared.default) return { value: declared.default, source: "default" };
  return UNSET;
}

function missingApiKeyRequirement(definition: ProviderDefinition): ProviderRequirement | undefined {
  const declaredKey = definition.connection?.apiKey;
  if (!declaredKey?.required) return undefined;
  return { field: "apiKey", env: declaredKey.env ?? [] };
}

function missingBaseUrlRequirement(
  definition: ProviderDefinition,
  baseUrl: ResolvedValue,
  scope: ProviderTool | undefined,
): ProviderRequirement | undefined {
  const target = baseUrlTargetFor(definition.connection?.baseUrl, scope);
  if (!target) return undefined;
  const scoped = target.tool ? { tool: target.tool } : {};
  const env = target.declaration.env ?? [];
  if (baseUrl.problem) {
    return { field: "baseUrl", ...scoped, env, problem: baseUrl.problem };
  }
  if (!baseUrl.value && target.declaration.required) {
    return { field: "baseUrl", ...scoped, env };
  }
  return undefined;
}

function readinessFor(
  definition: ProviderDefinition,
  connection: ResolvedConnection,
  scope: ProviderTool | undefined,
): ProviderReadiness {
  const missing: ProviderRequirement[] = [];
  const declaredKey = definition.connection?.apiKey;
  if (declaredKey?.required && !connection.apiKey.value) {
    const keyRequirement = missingApiKeyRequirement(definition);
    if (keyRequirement) missing.push(keyRequirement);
  }
  const baseUrlRequirement = missingBaseUrlRequirement(definition, connection.baseUrl, scope);
  if (baseUrlRequirement) missing.push(baseUrlRequirement);
  return { ready: missing.length === 0, missing };
}

/**
 * Resolves every declared field of one provider once.
 *
 * @param definition - The provider metadata.
 * @param config - The parsed config.
 * @param env - Environment view to read; defaults to `process.env`.
 * @returns The immutable snapshot with per-scope readiness.
 */
export function resolveProvider(
  definition: ProviderDefinition,
  config: WebToolsConfig,
  env: ConfigEnvironment = process.env,
): ResolvedProvider {
  const apiKey = resolveApiKey(definition, config, env);
  const baseUrls: ResolvedBaseUrl[] = baseUrlScopes(definition.connection?.baseUrl).map((tool) => {
    const value = resolveBaseUrl(definition, config, tool, env);
    return tool === undefined ? { value } : { tool, value };
  });
  const resolvedBaseUrl = (scope: ProviderTool | undefined): ResolvedValue => {
    const exact = baseUrls.find((entry) => entry.tool === scope);
    if (exact) return exact.value;
    // A shorthand declaration answers every capability it serves.
    if (scope !== undefined) {
      return baseUrls.find((entry) => entry.tool === undefined)?.value ?? UNSET;
    }
    return UNSET;
  };

  const connection = (scope: ProviderTool | undefined): ResolvedConnection => ({
    apiKey,
    baseUrl: resolvedBaseUrl(scope),
  });

  const cache = new Map<ProviderTool | undefined, ProviderReadiness>();
  const readiness = (scope: ProviderTool | undefined): ProviderReadiness => {
    const cached = cache.get(scope);
    if (cached) return cached;
    const result = readinessFor(definition, connection(scope), scope);
    cache.set(scope, result);
    return result;
  };

  const declaredScopes = baseUrlScopes(definition.connection?.baseUrl);
  const missingAll: ProviderRequirement[] = readiness(undefined).missing.filter(
    (requirement) => requirement.field === "apiKey",
  );
  for (const scope of declaredScopes) {
    missingAll.push(
      ...readiness(scope).missing.filter((requirement) => requirement.field === "baseUrl"),
    );
  }

  const options: ResolvedOption[] = Object.keys(definition.options ?? {}).map((name) => ({
    name,
    value: resolveProviderOption(definition, name, config, env),
  }));
  const optionEntries: [string, string][] = [];
  for (const { name, value } of options) {
    if (value.value !== undefined) optionEntries.push([name, value.value]);
  }
  const optionsValues: Record<string, string> = Object.fromEntries(optionEntries);

  return {
    definition,
    apiKey,
    baseUrls,
    options,
    optionsValues,
    headers: resolveProviderHeaders(config, definition.name),
    connection,
    readiness,
    readinessAll: { ready: missingAll.length === 0, missing: missingAll },
  };
}

/**
 * Resolves one provider by catalog name.
 *
 * @param catalog - The loaded provider catalog.
 * @param providerName - The provider name to find.
 * @param config - The parsed config.
 * @param env - Environment view to read; defaults to `process.env`.
 * @returns The snapshot, or `undefined` for an unknown provider.
 */
export function resolveProviderByName(
  catalog: ProviderCatalog,
  providerName: string,
  config: WebToolsConfig,
  env: ConfigEnvironment = process.env,
): ResolvedProvider | undefined {
  const definition = findProvider(catalog, providerName);
  return definition ? resolveProvider(definition, config, env) : undefined;
}

/**
 * The headers as a provider call sees them, or `undefined` when none are usable.
 *
 * @param snapshot - The resolved provider metadata.
 * @returns The configured headers, or `undefined` when both maps are empty.
 */
export function providerHeadersFor(snapshot: ResolvedProvider): ProviderHeaders | undefined {
  return hasConfiguredHeaders(snapshot.headers.headers) ? snapshot.headers.headers : undefined;
}

/**
 * What a requirement is missing, in the words a list can show.
 *
 * @param requirement - The unmet requirement.
 * @returns The noun for the missing field.
 */
export function requirementNoun(requirement: ProviderRequirement): string {
  const scope = requirement.tool ? `${requirement.tool} ` : "";
  if (requirement.problem) return `valid ${scope}base URL`;
  return requirement.field === "apiKey" ? "API key" : `${scope}base URL`;
}

/**
 * The error a tool raises before it calls a provider that is not set up.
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
    const scope = requirement.tool ? `${requirement.tool} ` : "";
    if (requirement.problem) {
      return `a valid http(s) base URL${requirement.tool ? ` for ${requirement.tool}` : ""}`;
    }
    const article = /^[aeiou]/i.test(scope) ? "an" : "a";
    const what = requirement.field === "apiKey" ? "an API key" : `${article} ${scope}base URL`;
    const where = requirement.env.length > 0 ? ` (set ${requirement.env.join(" or ")})` : "";
    return `${what}${where}`;
  };
  return `Provider "${providerName}" needs ${missing.map(describe).join(" and ")}. Run /webbox config to configure it.`;
}
