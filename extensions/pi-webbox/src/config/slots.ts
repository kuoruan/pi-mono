/**
 * The slots: which provider each tool would use, and why — the load-time
 * decision (ADR 0002), and nothing else.
 *
 * A slot answers one question: is this tool registered, and by which provider.
 * Resolution is `provider-resolution.ts`, call preparation is `runtime/prepare.ts`,
 * and the `/webbox status` report is `status.ts`. Nothing here reads the environment:
 * selecting a provider never depends on whether its key happens to be set.
 */

import { findProvider } from "#src/catalog/registry.ts";
import type { ProviderCatalog, ProviderTool } from "#src/catalog/types.ts";
import { DEFAULT_PROVIDER_NAMES } from "#src/constants.ts";

import type { WebToolsConfig } from "./schema.ts";

/**
 * Which tool is enabled at load: the resolved slots, one entry per capability.
 * Answers cost a model call, so that slot is the one with no default.
 */
export type ToolScope = Record<ProviderTool, SlotResolution>;

/** The provider a call would use, and which tier decided it. */
export type ActiveProvider =
  | {
      name: string;
      source: "config" | "default";
      /** Ordered providers tried after the primary when the configured slot is an array. */
      fallbacks?: string[];
    }
  /** `fallback` keeps the shared choice that had no capability for this slot. */
  | { name: string; source: "fallback"; fallbackFrom: string };

/**
 * One slot, resolved: what serves it, or why nothing does.
 *
 * `disabled` says why nothing serves the slot — `null` is an explicit `null` in
 * the config, `unset` a slot with no default that neither form named (the answer
 * slot). `invalid` is a name the catalog does not know or one without this
 * slot's capability — reported, never silently replaced, and never fatal to the
 * other slots or to `/webbox`.
 */
export type SlotResolution =
  | { kind: "disabled"; reason: "null" | "unset" }
  | { kind: "provider"; provider: ActiveProvider }
  | { kind: "invalid"; problem: string };

/** A slot that resolved a provider: the one kind that registers its tool. */
export type ProviderSlot = Extract<SlotResolution, { kind: "provider" }>;

/**
 * Whether a slot registers its tool, given its resolution.
 *
 * @param slot - The resolved slot.
 * @returns True only for a slot that resolved a provider.
 */
export function isSlotEnabled(slot: SlotResolution): slot is ProviderSlot {
  return slot.kind === "provider";
}

/**
 * What the `provider` key says for one slot, before anything is resolved.
 *
 * The shared and per-slot shapes carry different promises (ADR 0002): a string is a shared
 * choice, which the fetch slot may fall back from, while an object answers for
 * exactly this slot. Naming that difference here is what keeps the rest of this
 * module — and every caller — from re-reading the shape itself.
 */
type SlotInput =
  | { form: "shared"; name: string }
  | { form: "slot"; value: string | string[] | null | undefined };

/**
 * The slots the shared `provider: "<name>"` form speaks for. An answer spends a
 * model call, so it takes its own slot: a config written for search and fetch
 * never starts paying for one (ADR 0006).
 */
const SHARED_FORM_TOOLS: readonly ProviderTool[] = ["search", "fetch"];

/**
 * Reads the `provider` key for one slot. The one place the shape is decoded.
 *
 * @param config - The parsed config.
 * @param tool - The slot to read.
 * @returns The shared name, or this slot's own value.
 */
function slotInput(config: WebToolsConfig, tool: ProviderTool): SlotInput {
  const configured = config.provider;
  if (typeof configured === "string") return { form: "shared", name: configured.trim() };
  const value = configured?.[tool];
  if (value === null) return { form: "slot", value: null };
  if (Array.isArray(value)) return { form: "slot", value: [...value] };
  const trimmed = typeof value === "string" ? value.trim() : undefined;
  return { form: "slot", value: trimmed ? trimmed : undefined };
}

/**
 * The value the config file holds for one slot, as written.
 *
 * A shared choice answers for the slots it speaks for (`SHARED_FORM_TOOLS`), so
 * `/webbox` shows the same name in each of those and nothing for the answer
 * slot; the object form answers per slot, with `null` kept as the explicit
 * "disabled" rather than read as "absent".
 *
 * @param config - The parsed config.
 * @param tool - The slot to read.
 * @returns The trimmed name or configured list, `null` for "disabled", or
 * `undefined` for "unset".
 */
export function storedSlotValue(
  config: WebToolsConfig,
  tool: ProviderTool,
): string | string[] | null | undefined {
  const input = slotInput(config, tool);
  if (input.form === "shared") {
    return SHARED_FORM_TOOLS.includes(tool) && input.name ? input.name : undefined;
  }
  return input.value;
}

/**
 * Resolves one slot (ADR 0002).
 *
 * A string config is a shared choice: `SHARED_FORM_TOOLS` take the name, and the
 * fetch slot falls back to the built-in HTTP provider when the shared provider
 * cannot fetch — at selection time, before any request, because that is the only
 * capability gap a string cannot express per slot. In the object form each slot
 * is its own choice: omitted means the slot's default, `null` means the tool is
 * not registered, and a name that cannot serve the slot is an error.
 *
 * @param catalog - The providers this session loaded, for capability lookup.
 * @param config - The parsed config.
 *   The answer slot has neither a default nor a shared choice: only a per-slot
 *   `answer` enables it (ADR 0006).
 * @param tool - The slot to resolve.
 * @returns The slot's provider, or why it has none.
 */
export function resolveSlot(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  tool: ProviderTool,
): SlotResolution {
  const input = slotInput(config, tool);
  if (input.form === "shared") {
    return resolveSharedSlot(catalog, tool, input.name);
  }
  return resolveSlotValue(catalog, tool, input.value);
}

/**
 * The slot a tool gets when nothing names a provider for it.
 *
 * @param tool - The slot to resolve.
 * @returns The default slot resolution.
 */
function defaultSlot(tool: ProviderTool): SlotResolution {
  return tool === "answer"
    ? { kind: "disabled", reason: "unset" }
    : { kind: "provider", provider: { name: DEFAULT_PROVIDER_NAMES[tool], source: "default" } };
}

/**
 * Resolves a slot whose input came from the shared `provider: "<name>"` form.
 *
 * @param catalog - The providers this session loaded.
 * @param tool - The slot to resolve.
 * @param shared - The configured shared provider name.
 * @returns The slot resolution, including any fetch fallback.
 */
function resolveSharedSlot(
  catalog: ProviderCatalog,
  tool: ProviderTool,
  shared: string,
): SlotResolution {
  if (!SHARED_FORM_TOOLS.includes(tool)) return { kind: "disabled", reason: "unset" };
  if (!shared) return defaultSlot(tool);
  const meta = findProvider(catalog, shared);
  if (!meta) return { kind: "invalid", problem: `Unknown provider: "${shared}"` };
  if (meta[tool]) {
    return { kind: "provider", provider: { name: shared, source: "config" } };
  }
  if (tool === "fetch") {
    return {
      kind: "provider",
      provider: {
        name: DEFAULT_PROVIDER_NAMES.fetch,
        source: "fallback",
        fallbackFrom: shared,
      },
    };
  }
  return { kind: "invalid", problem: `Provider "${shared}" cannot search` };
}

/**
 * Resolves this slot's own value from the object form: disabled, default, list,
 * or name.
 *
 * @param catalog - The providers this session loaded.
 * @param tool - The slot to resolve.
 * @param value - The configured slot value.
 * @returns The slot resolution for that value.
 */
function resolveSlotValue(
  catalog: ProviderCatalog,
  tool: ProviderTool,
  value: string | string[] | null | undefined,
): SlotResolution {
  if (value === null) return { kind: "disabled", reason: "null" };
  if (value === undefined) return defaultSlot(tool);
  if (Array.isArray(value)) {
    if (tool === "answer") {
      return { kind: "invalid", problem: "Provider list is not supported for answer" };
    }
    return resolveProviderList(catalog, tool, value);
  }
  return resolveNamedSlot(catalog, tool, value);
}

/**
 * Resolves a single configured provider name for one slot.
 *
 * @param catalog - The providers this session loaded.
 * @param tool - The slot to resolve.
 * @param value - The configured provider name.
 * @returns The resolved provider, or why the name cannot serve the slot.
 */
function resolveNamedSlot(
  catalog: ProviderCatalog,
  tool: ProviderTool,
  value: string,
): SlotResolution {
  const meta = findProvider(catalog, value);
  if (!meta) return { kind: "invalid", problem: `Unknown provider: "${value}"` };
  if (!meta[tool]) {
    return { kind: "invalid", problem: `Provider "${value}" cannot ${tool}` };
  }
  return { kind: "provider", provider: { name: value, source: "config" } };
}

/**
 * Resolves an ordered provider list: first is primary, the rest are fallbacks.
 * A one-element list resolves to the same shape as the single-name form.
 *
 * @param catalog - The providers this session loaded.
 * @param tool - The capability every entry must serve.
 * @param raw - The configured provider names.
 * @returns The resolved chain, or the first configuration problem.
 */
function resolveProviderList(
  catalog: ProviderCatalog,
  tool: ProviderTool,
  raw: readonly unknown[],
): SlotResolution {
  if (raw.length === 0) {
    return { kind: "invalid", problem: "Provider list must contain at least one provider" };
  }
  const names: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") {
      return { kind: "invalid", problem: "Provider list must contain provider names" };
    }
    const name = entry.trim();
    if (!name) {
      return { kind: "invalid", problem: "Provider list contains an empty provider name" };
    }
    if (names.includes(name)) {
      return { kind: "invalid", problem: `Duplicate provider in list: "${name}"` };
    }
    const meta = findProvider(catalog, name);
    if (!meta) return { kind: "invalid", problem: `Unknown provider: "${name}"` };
    if (!meta[tool]) {
      return { kind: "invalid", problem: `Provider "${name}" cannot ${tool}` };
    }
    names.push(name);
  }
  const [name, ...fallbacks] = names;
  if (name === undefined) {
    return { kind: "invalid", problem: "Provider list must contain at least one provider" };
  }
  return {
    kind: "provider",
    provider: {
      name,
      source: "config",
      ...(fallbacks.length > 0 ? { fallbacks } : {}),
    },
  };
}

/**
 * Every slot, resolved — the load-time decision. A slot error leaves its tool
 * unregistered without affecting the other slots, and `/webbox` is registered
 * regardless.
 *
 * @param catalog - The providers this session loaded.
 * @param config - The parsed config.
 * @returns One resolution per tool.
 */
export function resolveToolScope(catalog: ProviderCatalog, config: WebToolsConfig): ToolScope {
  return {
    search: resolveSlot(catalog, config, "search"),
    fetch: resolveSlot(catalog, config, "fetch"),
    answer: resolveSlot(catalog, config, "answer"),
  };
}

/**
 * The provider a resolved slot serves, if any — the reader every caller that
 * already holds a slot uses, so one resolution serves the tool, the session and
 * the report.
 *
 * @param slot - The resolved slot.
 * @returns The provider and its tier, or `undefined` for a disabled or invalid slot.
 */
export function activeProviderOf(slot: SlotResolution): ActiveProvider | undefined {
  return slot.kind === "provider" ? slot.provider : undefined;
}

/**
 * The ordered providers a resolved slot tries: the primary first, then any
 * configured fallbacks.
 *
 * @param active - The resolved binding, if the slot has one.
 * @returns The provider names in try order.
 */
export function providerChainOf(active: ActiveProvider | undefined): string[] {
  if (!active) return [];
  const fallbacks = "fallbacks" in active ? (active.fallbacks ?? []) : [];
  return [active.name, ...fallbacks];
}
