/**
 * The command's read-only output: `/webbox status` (what the config resolves to
 * and what this session registered), the bare `/webbox` overview, and
 * `/webbox providers` (which implementations can serve each slot).
 *
 * Pure formatting over the session and the config file, so each can be rendered
 * in tests without a Pi context.
 */

import { getConfigPath } from "#src/config/config.ts";
import {
  providerReadinessForAll,
  requirementNoun,
  type ProviderRequirement,
  type ResolvedValue,
} from "#src/config/connections.ts";
import { resolveProviderHeaders } from "#src/config/headers.ts";
import { maskApiKey } from "#src/config/mask.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import {
  activeProviderOf,
  isSlotEnabled,
  type SlotResolution,
  type ToolScope,
} from "#src/config/slots.ts";
import { providerStatus } from "#src/config/status.ts";
import { GITHUB_TOKEN_ENV_VAR } from "#src/fetch/interceptors/index.ts";
import { sessionChange, type WebboxSession } from "#src/session.ts";

const CONFIG_PATH = getConfigPath();

/**
 * Renders a resolved value as `*** (source)`, or `unset`.
 *
 * @param resolved - The value and the tier that supplied it.
 * @param mask - Whether the value is a secret.
 * @returns The display form.
 */
function describeValue(resolved: ResolvedValue, mask: boolean): string {
  if (resolved.problem) return `invalid (source: ${resolved.source})`;
  if (resolved.value === undefined) return "unset";
  const shown = mask ? maskApiKey(resolved.value) : "set";
  return `${shown} (source: ${resolved.source})`;
}

/**
 * Describes a provider's configured request headers by count, never by value:
 * a header is often a credential, and `/webbox status` is the unsafe place to
 * learn one.
 *
 * @param config - The config as loaded from disk.
 * @param providerName - The provider whose entry to summarise.
 * @returns The summary, or `undefined` when nothing is configured for it.
 */
function describeHeaders(config: WebToolsConfig, providerName: string): string | undefined {
  const { headers, invalid } = resolveProviderHeaders(config, providerName);
  const api = Object.keys(headers.api).length;
  const targets = Object.keys(headers.target).length;
  if (api === 0 && targets === 0 && invalid === 0) return undefined;
  const parts: string[] = [];
  if (api > 0) parts.push(`${api} api`);
  if (targets > 0) parts.push(`${targets} target ${targets === 1 ? "origin" : "origins"}`);
  if (invalid > 0) parts.push(`${invalid} dropped`);
  return `headers ${parts.join(", ")}`;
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
 * @returns The lines for both tools and, when it applies, the pending note.
 */
function slotLines(session: WebboxSession, scope: ToolScope): string[] {
  const lines = (["search", "fetch"] as const).map(
    (tool) => `  ${tool} provider: ${describeSlot(scope[tool])}`,
  );
  const change = sessionChange(session, scope);
  if (change.toolsChanged || change.bindingsChanged) {
    lines.push(
      `  in effect now: ${describeApplied(session.scope, {
        search: session.providers.search?.name,
        fetch: session.providers.fetch?.name,
      })}`,
    );
    lines.push(
      `  on next load: ${describeApplied(scope, {
        search: activeProviderOf(scope.search)?.name,
        fetch: activeProviderOf(scope.fetch)?.name,
      })}`,
    );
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
  const { scope, providers } = providerStatus(session.catalog, current);
  const lines = [
    "Web tools config:",
    `  config file: ${CONFIG_PATH}`,
    ...slotLines(session, scope),
  ];

  lines.push("");
  lines.push("  providers:");
  for (const row of providers) {
    const parts: string[] = [];
    if (row.apiKey) parts.push(`api key ${describeValue(row.apiKey, true)}`);
    for (const { tool, value } of row.baseUrls ?? []) {
      // A split declaration names the capability the URL serves; the shorthand
      // declares the provider's own endpoint, and nothing needs naming.
      parts.push(`base URL ${tool ? `${tool} ` : ""}${describeValue(value, false)}`);
    }
    if (!row.ready) parts.push(`missing ${row.missing.map(describeRequirement).join(", ")}`);
    const headers = describeHeaders(current, row.name);
    if (headers) parts.push(headers);
    lines.push(`    ${row.name}: ${parts.join(", ")}`);
  }
  // Headers can also be configured for a provider that declares no connection
  // (`http`, whose whole configuration is these headers), so it has no row yet.
  const listed = new Set(providers.map((row) => row.name));
  for (const name of Object.keys(current.headers ?? {})) {
    const headers = listed.has(name) ? undefined : describeHeaders(current, name);
    if (headers) lines.push(`    ${name}: ${headers}`);
  }

  // A skipped module is not fatal and not visible any other way: without this
  // block the provider it meant to add is simply absent.
  const diagnostics = session.catalog.diagnostics;
  if (diagnostics.length > 0) {
    lines.push("");
    lines.push("Skipped provider modules:");
    for (const { file, reason } of diagnostics) lines.push(`  ${file}: ${reason}`);
  }

  lines.push("");
  lines.push("URL interceptors:");
  const githubInterceptor = session.interceptors.github;
  if (githubInterceptor) {
    const opts = githubInterceptor.resolvedOptions;
    const token = process.env[GITHUB_TOKEN_ENV_VAR]?.trim();
    lines.push(
      `  github: enabled (${GITHUB_TOKEN_ENV_VAR}: ${maskApiKey(token)}, maxRepoSizeMB: ${opts.maxRepoSizeMB}, clonePath: ${opts.clonePath})`,
    );
  } else {
    lines.push("  github: disabled");
    lines.push('  ↳ enable:  add  "interceptors": { "github": true }   to config.json');
    lines.push(
      '  ↳ disable: set  "interceptors": { "github": false }  to override a consumer-enabled default',
    );
  }

  return lines.join("\n");
}

/** The commands this handler answers, in the order the overview lists them. */
export const SUBCOMMANDS = ["status", "config", "providers", "help"] as const;

/** What an unrecognised or incomplete invocation prints. */
export const USAGE =
  "Usage: /webbox, /webbox status, /webbox config, /webbox providers, /webbox help";

/**
 * Renders the bare `/webbox` output: what each tool currently resolves to, and
 * where the settings live. Read-only, so it is the safe thing to type first.
 *
 * @param current - The config as loaded from disk.
 * @param session - What this load registered.
 * @returns The overview.
 */
export function formatOverview(current: WebToolsConfig, session: WebboxSession): string {
  const { scope } = providerStatus(session.catalog, current);
  return [
    "Web tools:",
    ...slotLines(session, scope),
    `  config file: ${CONFIG_PATH}`,
    `  /webbox ${SUBCOMMANDS.join(" · ")}`,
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
    const can = (["search", "fetch"] as const).filter((tool) => meta.capabilities[tool]);
    const parts = [can.join(", ")];
    const readiness = providerReadinessForAll(session.catalog, meta, current);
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
      const { name, source, fallbackFrom } = slot.provider;
      if (source === "fallback" && fallbackFrom) {
        return `${name} (source: fallback — "${fallbackFrom}" cannot fetch)`;
      }
      return `${name} (source: ${source})`;
    }
    case "disabled":
      return "disabled (set to null)";
    case "invalid":
      return `invalid (${slot.problem})`;
  }
}

/**
 * Renders a tool set and its bindings as `search = <provider>, fetch = <provider>`.
 *
 * @param scope - The slots this set was built from.
 * @param bindings - The provider behind each registered tool.
 * @returns One slot per tool, or `(not registered)` for an absent tool.
 */
function describeApplied(scope: ToolScope, bindings: { search?: string; fetch?: string }): string {
  const slot = (tool: "search" | "fetch") =>
    `${tool} = ${
      isSlotEnabled(scope[tool]) ? (bindings[tool] ?? "(unbound)") : "(not registered)"
    }`;
  return `${slot("search")}, ${slot("fetch")}`;
}
