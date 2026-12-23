/**
 * The command's read-only output: `/webbox status` (what the config resolves to
 * and what this session registered), the bare `/webbox` overview, and
 * `/webbox providers` (which implementations can serve each slot).
 *
 * Pure formatting over the session and the config file, so each can be rendered
 * in tests without a Pi context.
 */

import { resolveCacheSettings } from "#src/cache/content-cache.ts";
import { findProvider } from "#src/catalog/registry.ts";
import type { ProviderDefinition, ProviderHeaders, ProviderTool } from "#src/catalog/types.ts";
import { resolveProviderHeaders, type ResolvedProviderHeaders } from "#src/config/headers.ts";
import { maskApiKey } from "#src/config/mask.ts";
import {
  requirementNoun,
  resolveProvider,
  type ProviderRequirement,
  type ResolvedProvider,
  type ResolvedValue,
} from "#src/config/provider-resolution.ts";
import { proxySettingsFor } from "#src/config/proxy.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import {
  isSlotEnabled,
  providerChainOf,
  type SlotResolution,
  type ToolScope,
} from "#src/config/slots.ts";
import { providerStatus } from "#src/config/status.ts";
import { GITHUB_TOKEN_ENV_VAR, PROVIDER_TOOLS } from "#src/constants.ts";
import { bindingsOf, type SessionProviders, type WebboxSession } from "#src/session.ts";
import { formatByteSize } from "#src/support/bytes.ts";
import { formatDuration } from "#src/support/duration.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { firstEnvVar } from "#src/support/values.ts";

import { SUBCOMMANDS } from "./subcommands.ts";

/** The two proxy paths. `fetch` shares its name with a tool; `api` does not. */
type ProxyPath = "api" | "fetch";

/**
 * Renders a secret resolved value as `*** (source)`, `invalid`, or `unset`.
 *
 * @param resolved - The value and the tier that supplied it.
 * @returns The display form.
 */
function describeSecretValue(resolved: ResolvedValue): string {
  if (resolved.problem) return `invalid (source: ${resolved.source})`;
  if (resolved.value === undefined) return "unset";
  return `${maskApiKey(resolved.value)} (source: ${resolved.source})`;
}

/**
 * Renders a non-secret resolved value as `set (source)`, `invalid`, or `unset`.
 *
 * @param resolved - The value and the tier that supplied it.
 * @returns The display form.
 */
function describePresentValue(resolved: ResolvedValue): string {
  if (resolved.problem) return `invalid (source: ${resolved.source})`;
  if (resolved.value === undefined) return "unset";
  return `set (source: ${resolved.source})`;
}

/**
 * Describes a provider's configured request headers by count, never by value:
 * a header is often a credential, and `/webbox status` is not the place to
 * learn one.
 *
 * @param resolved - The provider's resolved headers and dropped count.
 * @param definition - The provider definition, when the catalog knows it.
 * @returns The summary, or `undefined` when nothing is configured for it.
 */
function describeHeaders(
  resolved: ResolvedProviderHeaders,
  definition: ProviderDefinition | undefined,
): string | undefined {
  const { headers, invalid } = resolved;
  const api = Object.keys(headers.api).length;
  const targets = Object.keys(headers.target).length;
  if (api === 0 && targets === 0 && invalid === 0) return undefined;
  const parts: string[] = [];
  if (api > 0) parts.push(`${api} api${describeUnusedHalf(definition, "api")}`);
  if (targets > 0) {
    const noun = targets === 1 ? "origin" : "origins";
    parts.push(`${targets} target ${noun}${describeUnusedHalf(definition, "target")}`);
  }
  if (invalid > 0) parts.push(`${invalid} dropped`);
  return `headers ${parts.join(", ")}`;
}

/**
 * Says when one half of the configured headers will never be sent: either map
 * is accepted for every provider, so the report says which half that provider's
 * requests can carry. A provider definition declares its header usage; when a
 * custom module does not declare it, nothing is claimed about either half.
 *
 * @param definition - The provider definition, when the catalog knows it.
 * @param half - The request half being described.
 * @returns The suffix to append, or `""` when the provider may send it.
 */
function describeUnusedHalf(
  definition: ProviderDefinition | undefined,
  half: keyof ProviderHeaders,
): string {
  const usage = definition?.headers;
  if (!usage) return "";
  const used = half === "api" ? usage.api === true : usage.target === true;
  return used ? "" : " (not used by this provider)";
}

/**
 * Renders one resolved provider option. Options are not secrets; its value is
 * shown alongside the tier that supplied it.
 *
 * @param resolved - The value and the tier that supplied it.
 * @returns The display form.
 */
function describeOptionValue(resolved: ResolvedValue): string {
  if (resolved.value === undefined) return "unset";
  return `${resolved.value} (source: ${resolved.source})`;
}

/**
 * Renders one unsatisfied requirement.
 *
 * @param requirement - The missing field and the variables that would satisfy it.
 * @returns The display form.
 */
function describeRequirement(requirement: ProviderRequirement): string {
  const what = requirementNoun(requirement);
  return requirement.env.length > 0 ? `${what} (${requirement.env.join(" or ")})` : what;
}

/**
 * The per-tool lines, plus the applied-versus-pending pair when the file and
 * this session disagree. `scope` describes the file; what a registered tool
 * actually uses is a load-time fact, so a save that has not taken effect yet is
 * shown next to it rather than replacing it.
 *
 * @param session - What this load registered.
 * @param scope - The file as a resolved scope.
 * @param snapshots - Resolved snapshots for every catalog provider.
 * @returns The lines for every slot and, when it applies, the pending note.
 */
function slotLines(
  session: WebboxSession,
  scope: ToolScope,
  snapshots: ReadonlyMap<string, ResolvedProvider>,
): string[] {
  const lines = PROVIDER_TOOLS.map((tool) => `  ${tool} provider: ${describeSlot(scope[tool])}`);
  for (const tool of PROVIDER_TOOLS) {
    const slot = scope[tool];
    if (!isSlotEnabled(slot)) continue;
    for (const name of providerChainOf(slot.provider).slice(1)) {
      const snapshot = snapshots.get(name);
      if (!snapshot) continue;
      const readiness = snapshot.readiness(tool);
      const state = readiness.ready
        ? "ready"
        : `missing ${readiness.missing.map(describeRequirement).join(", ")}`;
      lines.push(`  ${tool} fallback ${name}: ${state}`);
    }
  }
  const change = session.sessionChange(scope);
  if (change.toolsChanged || change.bindingsChanged) {
    lines.push(`  in effect now: ${describeApplied(session.scope, session.providers)}`);
    lines.push(`  on next load: ${describeApplied(scope, bindingsOf(scope))}`);
    lines.push("  ↳ restart Pi to apply the change");
  }
  return lines;
}

/**
 * Renders the `/webbox status` report.
 *
 * @param current - The config as loaded from disk.
 * @param session - What this load registered, for the applied-vs-pending lines
 *   and the catalog's diagnostics.
 * @returns The report: one line per tool, one per provider that declares a
 *   connection, module diagnostics, and which interceptors are on.
 */
export function formatStatusReport(current: WebToolsConfig, session: WebboxSession): string {
  const { scope, providers, snapshots } = providerStatus(session.catalog, current, session.env);
  const lines = [
    "Web tools config:",
    `  config file: ${session.store.paths.configFile}`,
    ...slotLines(session, scope, snapshots),
  ];
  // Each section owns its own lines, not the blank line before it, so this order
  // is the only place the report's shape is stated.
  const sections = [
    describeProviders(providers, current, session, snapshots),
    describeNetwork(current),
    describeCache(current, session.store.paths.rootDir),
    describeSkippedModules(session),
    describeInterceptors(session),
  ];
  for (const section of sections) {
    if (section.length > 0) lines.push("", ...section);
  }
  return lines.join("\n");
}

/**
 * How each path reaches the network, and what a proxied fetch gives up.
 *
 * The proxy URL is never printed: it can carry credentials in its userinfo.
 *
 * @param current - The config as loaded.
 * @returns The section's lines.
 */
function describeNetwork(current: WebToolsConfig): string[] {
  const settings = proxySettingsFor(current);
  return [
    "network:",
    `  api: ${describeProxySetting(settings.api, "api")}`,
    `  fetch: ${describeProxySetting(settings.fetch, "fetch")}`,
  ];
}

/**
 * The persistent content cache state and location.
 *
 * @param current - The config as loaded.
 * @param rootDir - Extension root whose cache directory receives entries.
 * @returns The section's lines.
 */
function describeCache(current: WebToolsConfig, rootDir: string): string[] {
  const settings = resolveCacheSettings(current, rootDir);
  if (!settings.enabled) {
    return ["content cache:", "  status: disabled (opt-in via fetch.cache.enabled)"];
  }
  return [
    "content cache:",
    `  status: enabled (${settings.ttlMs / 60_000} min TTL, ${settings.maxEntries} entries, ${settings.maxSize} bytes)`,
    `  dir: ${settings.dir}`,
  ];
}

/**
 * One path's proxy setting, in the words `/webbox status` uses.
 *
 * @param setting - The setting as resolved.
 * @param path - Which path this line describes: only `fetch` has address checks to skip.
 * @returns The line's value, naming the source rather than the address.
 */
function describeProxySetting(setting: ProxySetting, path: ProxyPath): string {
  if (setting.kind === "invalid") return `invalid (${setting.reason}) — requests fail`;
  if (setting.kind === "direct") return "direct";

  const source =
    setting.kind === "env" ? "env (HTTPS_PROXY / HTTP_PROXY, NO_PROXY exempts)" : "proxy (config)";
  // The api path never resolves or pins, so the clause would be a lie there.
  return path === "fetch" ? `${source} — address checks skipped for proxied hops` : source;
}

/**
 * A line per connection row, then a line per configured header set that has no
 * row of its own.
 *
 * @param providers - The rows, already resolved.
 * @param current - The config as loaded, for header-only providers.
 * @param session - The loaded session and its catalog.
 * @param snapshots - Resolved snapshots for every catalog provider.
 * @returns The section's lines.
 */
function describeProviders(
  providers: readonly ResolvedProvider[],
  current: WebToolsConfig,
  session: WebboxSession,
  snapshots: ReadonlyMap<string, ResolvedProvider>,
): string[] {
  const lines = ["providers:"];
  for (const row of providers) {
    lines.push(`  ${row.definition.name}: ${describeProviderRow(row)}`);
  }
  // Headers can also be configured for a provider that declares no connection
  // (`http`, whose whole configuration is these headers), so it has no row yet.
  const listed = new Set(providers.map((row) => row.definition.name));
  for (const name of Object.keys(current.headers ?? {})) {
    if (listed.has(name)) continue;
    const snapshot = snapshots.get(name);
    const headers = snapshot
      ? describeHeaders(snapshot.headers, snapshot.definition)
      : describeHeaders(resolveProviderHeaders(current, name), findProvider(session.catalog, name));
    if (headers) lines.push(`  ${name}: ${headers}`);
  }
  return lines;
}

/**
 * What one provider row says about its connection: each value with the tier that
 * supplied it, then what is still missing, then its header count.
 *
 * A field that is both unset and required is named by the missing list alone,
 * together with the variable that would satisfy it: saying "unset" first only
 * delays the answer. A present-but-unusable value is not unset, so it keeps its
 * own token next to the requirement it fails.
 *
 * @param row - The provider's resolved connection.
 * @returns The row's text, after the provider name.
 */
function describeProviderRow(row: ResolvedProvider): string {
  const { missing, ready } = row.readinessAll;
  const parts: string[] = [];
  const unset = (field: ProviderRequirement["field"], tool?: ProviderTool): boolean =>
    missing.some(
      (requirement) =>
        !requirement.problem && requirement.field === field && requirement.tool === tool,
    );

  if (row.definition.connection?.apiKey && !unset("apiKey")) {
    parts.push(`api key ${describeSecretValue(row.apiKey)}`);
  }
  for (const { tool, value } of row.baseUrls) {
    if (unset("baseUrl", tool)) continue;
    // A split declaration names the capability the URL serves; the shorthand
    // declares the provider's own endpoint, and nothing needs naming.
    parts.push(`${tool ? `${tool} ` : ""}base URL ${describePresentValue(value)}`);
  }
  for (const option of row.options) {
    parts.push(`${option.name} ${describeOptionValue(option.value)}`);
  }
  if (!ready) parts.push(`missing ${missing.map(describeRequirement).join(", ")}`);
  const headers = describeHeaders(row.headers, row.definition);
  if (headers) parts.push(headers);
  return parts.join(", ");
}

/**
 * The modules this load refused to add, and why. A skipped module is not fatal
 * and not visible any other way: without this block the provider it meant to add
 * is simply absent.
 *
 * @param session - What this load registered.
 * @returns The section's lines, or none when every module loaded.
 */
function describeSkippedModules(session: WebboxSession): string[] {
  const diagnostics = session.catalog.diagnostics;
  if (diagnostics.length === 0) return [];
  return [
    "Skipped provider modules:",
    ...diagnostics.map(({ file, reason }) => `  ${file}: ${reason}`),
  ];
}

/**
 * The URL interceptors, and how to flip the one that is opt-in.
 *
 * @param session - What this load registered.
 * @returns The section's lines.
 */
function describeInterceptors(session: WebboxSession): string[] {
  const github = session.interceptors.describe().find((entry) => entry.name === "github");
  if (!github?.enabled) {
    return [
      "URL interceptors:",
      "  github: disabled",
      '  ↳ enable: add "interceptors": { "github": true } to config.json',
    ];
  }
  const opts = github.options;
  const token = firstEnvVar([GITHUB_TOKEN_ENV_VAR], session.env)?.value;
  return [
    "URL interceptors:",
    `  github: enabled (${GITHUB_TOKEN_ENV_VAR}: ${maskApiKey(token)}, maxRepoSize: ${formatByteSize(opts.maxRepoSizeBytes)}, cloneTimeout: ${formatDuration(opts.cloneTimeoutMs)}, clonePath: ${opts.clonePath})`,
  ];
}

/**
 * Renders the bare `/webbox` output: what each tool currently resolves to, and
 * where the settings live. Read-only, so it is the safe thing to type first.
 *
 * @param current - The config as loaded from disk.
 * @param session - What this load registered.
 * @returns The overview.
 */
export function formatOverview(current: WebToolsConfig, session: WebboxSession): string {
  const { scope, snapshots } = providerStatus(session.catalog, current, session.env);
  return [
    "Web tools:",
    ...slotLines(session, scope, snapshots),
    `  config file: ${session.store.paths.configFile}`,
    `  commands: /webbox ${SUBCOMMANDS.map((command) => command.name).join(" · ")}`,
  ].join("\n");
}

/**
 * Renders `/webbox providers`: every implementation this load can offer, what it
 * can do, and whether its declared connection is satisfied. Credentials are not
 * printed, only whether each is present.
 *
 * @param current - The config as loaded from disk.
 * @param session - What this load registered, for the catalog.
 * @returns The list, one provider per line.
 */
export function formatProviders(current: WebToolsConfig, session: WebboxSession): string {
  const lines = ["Providers:"];
  for (const meta of session.catalog.metas) {
    const can = PROVIDER_TOOLS.filter((tool) => meta[tool] !== undefined);
    const parts = [can.join(", ")];
    const readiness = resolveProvider(meta, current, session.env).readinessAll;
    if (!readiness.ready) {
      parts.push(`missing ${readiness.missing.map(describeRequirement).join(", ")}`);
    }
    lines.push(`  ${meta.name}: ${parts.join(" — ")}`);
  }
  return lines.join("\n");
}

/**
 * Renders one slot: the provider that serves it and why, or why nothing does.
 *
 * @param slot - The resolved slot.
 * @returns One line's worth of text.
 */
function describeSlot(slot: SlotResolution): string {
  switch (slot.kind) {
    case "provider": {
      const provider = slot.provider;
      const chain = providerChainOf(provider).join(" → ");
      if (provider.source === "fallback") {
        return `${provider.name} (source: fallback — "${provider.fallbackFrom}" cannot fetch)`;
      }
      return `${chain} (source: ${provider.source})`;
    }
    case "disabled":
      return slot.reason === "null" ? "disabled (set to null)" : "disabled (no default)";
    case "invalid":
      return `invalid (${slot.problem})`;
  }
}

/**
 * Renders a tool set and its bindings as `search = <provider>, fetch = <provider>`,
 * one entry per capability.
 *
 * @param scope - The slots this set was built from.
 * @param bindings - The provider behind each registered tool.
 * @returns One slot per tool, or `(not registered)` for an absent tool.
 */
function describeApplied(scope: ToolScope, bindings: SessionProviders): string {
  const slot = (tool: ProviderTool) => {
    const chain = providerChainOf(bindings[tool]).join(" → ");
    return `${tool} = ${isSlotEnabled(scope[tool]) ? chain || "(unbound)" : "(not registered)"}`;
  };
  return PROVIDER_TOOLS.map(slot).join(", ");
}
