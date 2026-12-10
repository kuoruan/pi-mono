/**
 * Whether a provider can run as configured, and what nothing satisfies.
 *
 * Readiness is one rule: a required field with nothing usable behind it is a
 * requirement, and a value that exists but is unusable blocks the provider
 * whether or not the field is required. Every surface that reports a provider —
 * `/webbox status`, `/webbox providers`, the picker, the pre-call check — asks
 * here, so none of them can drift. The two wording functions live beside it
 * because each phrase describes a requirement this module builds.
 */

import type { ProviderCatalog, ProviderMeta, ProviderTool } from "#src/catalog/types.ts";

import { baseUrlDeclarationFor, baseUrlScopes, isBaseUrlsByCapability } from "./base-urls.ts";
import { resolveConnection, type ResolvedConnection, type ValueProblem } from "./credentials.ts";
import type { WebToolsConfig } from "./schema.ts";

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
    // The scope is a word in the sentence, so its article has to agree with it:
    // "an answer base URL", "a search base URL".
    const article = /^[aeiou]/i.test(scope) ? "an" : "a";
    const what = requirement.field === "apiKey" ? "an API key" : `${article} ${scope}base URL`;
    const where = requirement.env.length > 0 ? ` (set ${requirement.env.join(" or ")})` : "";
    return `${what}${where}`;
  };
  return `Provider "${providerName}" needs ${missing.map(describe).join(" and ")}. Run /webbox config to configure it.`;
}
