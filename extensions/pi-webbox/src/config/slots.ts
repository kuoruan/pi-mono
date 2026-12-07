/**
 * The slots: which provider each tool would use, and why — the load-time
 * decision (ADR 0002), and nothing else.
 *
 * A slot answers one question: is this tool registered, and by which provider.
 * Credentials are `connections.ts`, adapter construction is `instantiate.ts`,
 * and the `/webbox status` report is `status.ts`. Nothing here reads the environment:
 * selecting a provider never depends on whether its key happens to be set.
 */

import { findProvider } from "#src/catalog/registry.ts";
import type { ProviderCatalog } from "#src/catalog/types.ts";

import type { WebToolsConfig } from "./schema.ts";

/** The two tools a provider slot can be configured for. */
export type ProviderTool = "search" | "fetch";

/** The default provider for each slot, used when the config omits it. */
export const DEFAULT_PROVIDER_NAMES = { search: "brave", fetch: "http" } as const;

/** Which tool is enabled at load; the resolved slots, one entry per tool. */
export interface ToolScope {
  search: SlotResolution;
  fetch: SlotResolution;
}

export type ProviderSource = "config" | "default" | "fallback";

/** The provider a call would use, and which tier decided it. */
export interface ActiveProvider {
  name: string;
  source: ProviderSource;
  /** For `fallback`: the shared choice that had no capability for this slot. */
  fallbackFrom?: string;
}

/**
 * One slot, resolved: what serves it, or why nothing does.
 *
 * `disabled` is an explicit `null` in the config. `invalid` is a name the
 * catalog does not know or one without this slot's capability — reported, never
 * silently replaced, and never fatal to the other slot or to `/webbox`.
 */
export type SlotResolution =
  | { tool: ProviderTool; kind: "disabled" }
  | { tool: ProviderTool; kind: "provider"; provider: ActiveProvider }
  | { tool: ProviderTool; kind: "invalid"; problem: string };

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
 * The two shapes carry different promises (ADR 0002): a string is a shared
 * choice, which the fetch slot may fall back from, while an object answers for
 * exactly this slot. Naming that difference here is what keeps the rest of this
 * module — and every caller — from re-reading the shape itself.
 */
type SlotInput =
  | { form: "shared"; name: string }
  | { form: "slot"; value: string | null | undefined };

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
  const trimmed = value?.trim();
  return { form: "slot", value: trimmed ? trimmed : undefined };
}

/**
 * The value the config file holds for one slot, as written.
 *
 * A shared choice answers for both slots, so `/webbox` shows the same name in
 * each; the object form answers per slot, with `null` kept as the explicit
 * "disabled" rather than read as "absent".
 *
 * @param config - The parsed config.
 * @param tool - The slot to read.
 * @returns The trimmed name, `null` for "disabled", or `undefined` for "absent".
 */
export function storedSlotValue(
  config: WebToolsConfig,
  tool: ProviderTool,
): string | null | undefined {
  const input = slotInput(config, tool);
  if (input.form === "shared") return input.name ? input.name : undefined;
  return input.value;
}

/**
 * Builds a slot that resolved a provider.
 *
 * @param tool - The slot being built.
 * @param provider - The provider serving it, with its source.
 * @returns The resolved slot.
 */
function providerSlot(tool: ProviderTool, provider: ActiveProvider): SlotResolution {
  return { tool, kind: "provider", provider };
}

/**
 * Builds a slot that cannot use its configured provider.
 *
 * @param tool - The slot being built.
 * @param problem - What is wrong, without echoing the stored value.
 * @returns The invalid slot.
 */
function invalidSlot(tool: ProviderTool, problem: string): SlotResolution {
  return { tool, kind: "invalid", problem };
}

/**
 * Resolves one slot (ADR 0002).
 *
 * A string config is a shared choice: both slots take the name, and the fetch
 * slot falls back to the built-in HTTP provider when the shared provider cannot
 * fetch — at selection time, before any request, because that is the only
 * capability gap a string cannot express per slot. In the object form each slot
 * is its own choice: omitted means the slot's default, `null` means the tool is
 * not registered, and a name that cannot serve the slot is an error.
 *
 * @param catalog - The providers this session loaded, for capability lookup.
 * @param config - The parsed config.
 * @param tool - The slot to resolve.
 * @returns The slot's provider, or why it has none.
 */
export function resolveSlot(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  tool: ProviderTool,
): SlotResolution {
  const defaultSlot = (): SlotResolution =>
    providerSlot(tool, { name: DEFAULT_PROVIDER_NAMES[tool], source: "default" });

  const input = slotInput(config, tool);
  if (input.form === "shared") {
    const shared = input.name;
    if (!shared) return defaultSlot();
    const meta = findProvider(catalog, shared);
    if (!meta) return invalidSlot(tool, `Unknown provider: "${shared}"`);
    if (meta.capabilities[tool]) {
      return providerSlot(tool, { name: shared, source: "config" });
    }
    if (tool === "fetch") {
      return providerSlot(tool, {
        name: DEFAULT_PROVIDER_NAMES.fetch,
        source: "fallback",
        fallbackFrom: shared,
      });
    }
    return invalidSlot(tool, `Provider "${shared}" cannot search`);
  }

  const value = input.value;
  if (value === null) return { tool, kind: "disabled" };
  if (value === undefined) return defaultSlot();

  const meta = findProvider(catalog, value);
  if (!meta) return invalidSlot(tool, `Unknown provider: "${value}"`);
  if (!meta.capabilities[tool]) {
    return invalidSlot(tool, `Provider "${value}" cannot ${tool}`);
  }
  return providerSlot(tool, { name: value, source: "config" });
}

/**
 * Both slots, resolved — the load-time decision. A slot error leaves its tool
 * unregistered without affecting the other slot, and `/webbox` is registered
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
