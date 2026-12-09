/**
 * The connections: what a provider's declared `connection` resolves to, whether
 * that is enough to run it, and what a setup answer writes back.
 *
 * Key = the declared env vars, in order → `apiKeys[name]`
 * Url = the declared env vars, in order → `baseUrls[name]` → its declared default
 * Written Url = `baseUrls[name]`, in the shape its declaration asks for
 *
 * One declaration (`ProviderMeta.connection`) feeds the resolver, `/webbox`'s
 * prompts, the picker's readiness marker, `/webbox status` and the pre-call check, so
 * none of them can drift. The config is passed in, never read here.
 */

import { findProvider } from "#src/catalog/registry.ts";
import {
  type BaseUrlDeclaration,
  type BaseUrlsByCapability,
  type BaseUrlSpec,
  type ProviderCatalog,
  type ProviderMeta,
  type ProviderTool,
} from "#src/catalog/types.ts";
import { PROVIDER_TOOLS } from "#src/constants.ts";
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
 * The declaration one capability gets. `undefined` names the provider's own
 * declaration, the one a single-object shorthand gives to both tools; a split
 * declaration has none, since each URL belongs to a capability.
 *
 * @param spec - The provider's declaration.
 * @param scope - The capability being resolved for, or `undefined` for the provider's own.
 * @returns The declaration for this scope, or `undefined` when it has none.
 */
export function baseUrlDeclarationFor(
  spec: BaseUrlSpec | undefined,
  scope: ProviderTool | undefined,
): BaseUrlDeclaration | undefined {
  if (!spec) return undefined;
  if (!isBaseUrlsByCapability(spec)) return spec;
  return scope === undefined ? undefined : spec[scope];
}

/**
 * Which capabilities a declaration gives a base URL to, in tool order.
 *
 * @param spec - The provider's declaration.
 * @returns The tools that declare a URL; both for the single-object shorthand.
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
  const map = config.baseUrls;
  if (!map || !Object.hasOwn(map, name)) return undefined;
  return map[name];
}

/**
 * Reads the base URL a provider's config entry gives one scope. A string is the
 * shorthand: it answers for whichever capability asks. A per-capability object
 * is read only for a split declaration — the form is written for one, so
 * honouring it for the other would make two surfaces disagree about one file.
 *
 * @param config - The parsed config.
 * @param name - The provider name.
 * @param scope - The capability being resolved for, or `undefined` for the provider's own.
 * @param split - Whether the provider declares one URL per capability.
 * @returns The configured URL, or `undefined`.
 */
function ownBaseUrl(
  config: WebToolsConfig,
  name: string,
  scope: ProviderTool | undefined,
  split: boolean,
): string | undefined {
  const entry = configuredBaseUrlEntry(config, name);
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object" || !split || scope === undefined) return undefined;
  return Object.hasOwn(entry, scope) ? entry[scope] : undefined;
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

/**
 * Whether a provider is ready to serve one capability. A declared default
 * satisfies a required base URL — "the user has not typed a URL" is not the same
 * as "unusable".
 *
 * @param catalog - The providers this session loaded.
 * @param meta - The provider metadata.
 * @param config - The parsed config.
 * @param scope - The capability it would serve, or `undefined` for the provider's own declarations.
 * @returns Whether it is ready for that scope, and what nothing satisfies.
 */
export function providerReadiness(
  catalog: ProviderCatalog,
  meta: ProviderMeta,
  config: WebToolsConfig,
  scope: ProviderTool | undefined,
): ProviderReadiness {
  return readinessFromResolved(meta, resolveConnection(catalog, meta.name, config, scope), scope);
}

/**
 * Every requirement blocking a provider, read from a caller's own view of one
 * scope: the one aggregate rule, in one place.
 *
 * The key is declared once, so it is checked once; a base URL is declared per
 * scope, so it is checked once per scope, in tool order. Callers differ only in
 * where a scope's readiness comes from — the snapshot `/webbox status` keeps for
 * display, or the live resolution `/webbox providers` and `/webbox config` use —
 * never in the rule itself.
 *
 * @param meta - The provider metadata.
 * @param readinessFor - That caller's readiness for one scope; called at most
 *   once per scope.
 * @returns The unsatisfied requirements: the key first, then base URLs in tool
 * order.
 */
export function missingRequirementsForScopes(
  meta: ProviderMeta,
  readinessFor: (scope: ProviderTool | undefined) => ProviderReadiness,
): ProviderRequirement[] {
  const resolved = new Map<ProviderTool | undefined, ProviderReadiness>();
  const readiness = (scope: ProviderTool | undefined): ProviderReadiness => {
    const cached = resolved.get(scope);
    if (cached !== undefined) return cached;
    const value = readinessFor(scope);
    resolved.set(scope, value);
    return value;
  };

  const missing: ProviderRequirement[] = readiness(undefined).missing.filter(
    (requirement) => requirement.field === "apiKey",
  );
  for (const scope of baseUrlScopes(meta.connection?.baseUrl)) {
    missing.push(
      ...readiness(scope).missing.filter((requirement) => requirement.field === "baseUrl"),
    );
  }
  return missing;
}

/**
 * Whether a provider is ready for every capability it declares. `/webbox
 * providers` lists a provider once and `/webbox config` marks it once, so both
 * ask this instead of picking a capability at random.
 *
 * @param catalog - The providers this session loaded.
 * @param meta - The provider metadata.
 * @param config - The parsed config.
 * @returns Whether it is ready everywhere, and every unsatisfied requirement.
 */
export function providerReadinessForAll(
  catalog: ProviderCatalog,
  meta: ProviderMeta,
  config: WebToolsConfig,
): ProviderReadiness {
  const missing = missingRequirementsForScopes(meta, (scope) =>
    providerReadiness(catalog, meta, config, scope),
  );
  return { ready: missing.length === 0, missing };
}

/**
 * Whether a provider is ready, given a connection that was already resolved for
 * one capability. The one implementation of readiness: callers holding a
 * snapshot (a tool call, `/webbox status`) use it directly instead of resolving
 * the same fields again.
 *
 * @param meta - The provider metadata.
 * @param connection - Its resolved key and base URL.
 * @param scope - The capability the snapshot was resolved for, or `undefined` for the provider's
 *   own.
 * @returns Whether it is ready, and the requirements nothing satisfies.
 */
export function readinessFromResolved(
  meta: ProviderMeta,
  connection: ResolvedConnection,
  scope: ProviderTool | undefined,
): ProviderReadiness {
  const missing: ProviderRequirement[] = [];
  const declaredKey = meta.connection?.apiKey;
  if (declaredKey?.required && !connection.apiKey.value) {
    missing.push({ field: "apiKey", env: declaredKey.env ?? [] });
  }
  // A base URL that is set but unusable blocks the provider whether or not the
  // field is required: `required` decides whether it may be absent, not whether
  // a broken value is acceptable.
  const declaredSpec = meta.connection?.baseUrl;
  const declaredUrl = baseUrlDeclarationFor(declaredSpec, scope);
  if (declaredUrl) {
    // The capability rides along only where a provider splits its URLs: the
    // requirement for a single-object declaration is the provider's own.
    const scoped =
      scope !== undefined && declaredSpec !== undefined && isBaseUrlsByCapability(declaredSpec)
        ? { tool: scope }
        : {};
    const resolvedUrl = connection.baseUrl;
    if (resolvedUrl.problem) {
      missing.push({
        field: "baseUrl",
        ...scoped,
        env: declaredUrl.env ?? [],
        problem: resolvedUrl.problem,
      });
    } else if (!resolvedUrl.value && declaredUrl.required) {
      missing.push({ field: "baseUrl", ...scoped, env: declaredUrl.env ?? [] });
    }
  }
  return { ready: missing.length === 0, missing };
}

/**
 * What a requirement is missing, in the words a list can show: `/webbox status`,
 * `/webbox providers` and the picker all print it. The tool's error message is a
 * sentence and phrases the same fact its own way.
 *
 * @param requirement - The unmet requirement.
 * @returns The noun for the missing field.
 */
export function requirementNoun(requirement: ProviderRequirement): string {
  // A split declaration gives a capability its own URL, and a list of two
  // missing base URLs is only readable when each names the one it belongs to.
  const scope = requirement.tool ? `${requirement.tool} ` : "";
  // The qualifier precedes the scope: "valid search base URL" is a noun phrase,
  // "search valid base URL" is not.
  if (requirement.problem) return `valid ${scope}base URL`;
  return requirement.field === "apiKey" ? "API key" : `${scope}base URL`;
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
    const scope = requirement.tool ? `${requirement.tool} ` : "";
    // The scope qualifies the URL, so it trails the noun: "a search valid base
    // URL" reads as a broken sentence in a one-line error.
    if (requirement.problem) {
      return `a valid http(s) base URL${requirement.tool ? ` for ${requirement.tool}` : ""}`;
    }
    const what = requirement.field === "apiKey" ? "an API key" : `a ${scope}base URL`;
    const where = requirement.env.length > 0 ? ` (set ${requirement.env.join(" or ")})` : "";
    return `${what}${where}`;
  };
  return `Provider "${providerName}" needs ${missing.map(describe).join(" and ")}. Run /webbox config to configure it.`;
}
