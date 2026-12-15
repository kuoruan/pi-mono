/**
 * `/webbox config`'s flow: pick a provider for each tool, ask for what it
 * declares, and answer with what to save. One entry, `runProviderSetup`, so the
 * command module keeps the dispatch and this module keeps the questions.
 *
 * Which fields to ask for comes from the provider's `connection` declaration;
 * the command module handles persistence. A field whose value comes from the
 * environment is reported, not asked for: a value typed here would be shadowed
 * by the variable and would never take effect.
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { findProvider } from "#src/catalog/registry.ts";
import type { BaseUrlSpec, ProviderDefinition, ProviderTool } from "#src/catalog/types.ts";
import { baseUrlScopes } from "#src/config/base-urls.ts";
import { ConfigDraft } from "#src/config/draft.ts";
import {
  missingRequirementMessage,
  requirementNoun,
  resolveProvider,
  type ResolvedValue,
} from "#src/config/provider-resolution.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import {
  providerChainOf,
  resolveSlot,
  type SlotResolution,
  storedSlotValue,
} from "#src/config/slots.ts";
import { PROVIDER_TOOLS } from "#src/constants.ts";
import type { WebboxSession } from "#src/session.ts";
import { isHttpUrl } from "#src/support/url.ts";
import { isNullOrUndef } from "#src/support/values.ts";

// One prompt per slot, and each one says what the choice does. The answer slot
// carries the warning because it is the one that spends a model call.
const SLOT_TITLES: Record<ProviderTool, string> = {
  search: "Search provider",
  fetch: "Fetch provider",
  answer: "Answer provider (off unless chosen)",
};

/** What an empty answer does to one field, spelled out in the prompt's title. */
type FieldState = "saved" | "default" | "unset";
// The host's input dialog takes a placeholder and never draws it, so the sentence
// that says what a blank line means has to travel in the title.
const FIELD_HINTS: Record<FieldState, string> = {
  saved: ' — Leave blank to keep the current value. Type "-" to clear it.',
  default: " — Leave blank to use the default URL.",
  unset: " — Leave blank to keep this field unset.",
};

/** What the flow produced: a config to save, a cancellation, or a refusal. */
export type SetupOutcome =
  | { kind: "saved"; config: WebToolsConfig; message: string }
  | { kind: "cancelled" }
  | { kind: "failed"; message: string };

/**
 * The row that turns a slot off: picking it writes `null`, which unregisters the
 * tool. It reads like the provider rows around it — a value, then what choosing
 * it does — because this is a "which provider" list, and `None` is a value.
 *
 * @param tool - The slot whose tool the row turns off.
 * @returns The row's label.
 */
const disabledChoice = (tool: ProviderTool) => `None (disables web_${tool})`;

/**
 * Runs the whole picker: every slot, then each picked provider's fields.
 *
 * Cancelling is `cancelled`, not "unchanged": the caller decides what to say.
 * A provider named in the file that this session does not have is `failed` with
 * its own message, so it cannot be mistaken for a cancel.
 *
 * @param session - The session, for the catalog and the slot resolution.
 * @param ctx - The command context the prompts and notices go through.
 * @returns The outcome the caller acts on.
 */
export async function runProviderSetup(
  session: WebboxSession,
  ctx: ExtensionCommandContext,
): Promise<SetupOutcome> {
  const current = session.store.read();

  const search = await chooseSlot(ctx, session, "search", current);
  if (!search) return { kind: "cancelled" };
  const fetch = await chooseSlot(ctx, session, "fetch", current);
  if (!fetch) return { kind: "cancelled" };
  const answer = await chooseSlot(ctx, session, "answer", current);
  if (!answer) return { kind: "cancelled" };
  const picks = { search, fetch, answer } satisfies Record<ProviderTool, SlotChoice>;

  const draft = ConfigDraft.from(current);
  // A provider picked for several slots is set up once, and its prompts cover
  // the capabilities it was picked for: a URL declared for `fetch` is not asked
  // for when only `search` chose the provider.
  const picked = new Map<string, Set<ProviderTool>>();
  for (const tool of PROVIDER_TOOLS) {
    const pick = picks[tool];
    if (pick.name === undefined) continue;
    const tools = picked.get(pick.name) ?? new Set<ProviderTool>();
    tools.add(tool);
    picked.set(pick.name, tools);
  }
  for (const [name, tools] of picked) {
    const meta = findProvider(session.catalog, name);
    if (!meta) {
      return {
        kind: "failed",
        message: `Unknown provider "${name}" in ${session.store.paths.configFile}`,
      };
    }
    if (!(await collectProviderSetup({ ctx, session, draft, meta, slots: tools }))) {
      return { kind: "cancelled" };
    }
  }

  // Every slot is always written, `null` included: an omitted field means
  // "default" (ADR 0002), so leaving one out would not express "disabled".
  // A broken slot the user did not fix keeps the value that broke it, so
  // pressing Enter never turns a reported error into a silent `null`.
  draft.setSlot("search", slotChoiceValue(picks.search));
  draft.setSlot("fetch", slotChoiceValue(picks.fetch));
  draft.setSlot("answer", singleSlotChoiceValue(picks.answer));
  const next = draft.build();

  return {
    kind: "saved",
    config: next,
    message: describeSelection(session, picks),
  };
}

/**
 * What the user picked for one slot: a provider name, nothing (disabled), or
 * the value already stored, kept as-is because it is broken.
 */
interface SlotChoice {
  name?: string;
  /** Fallback tail kept when the current primary provider is re-selected. */
  fallbacks?: string[];
  /** The stored value to keep untouched — a slot error the user did not fix. */
  keep?: string | string[];
}

/**
 * Turns one pick into the value written for a search/fetch slot. Re-selecting the
 * current provider keeps its configured fallback tail; choosing another provider
 * or disabling the tool replaces the whole chain.
 *
 * @param pick - The user's choice for the slot.
 * @returns A provider name, an ordered chain, or `null` for disabled.
 */
function slotChoiceValue(pick: SlotChoice): string | string[] | null {
  if (pick.keep !== undefined) return pick.keep;
  if (pick.name === undefined) return null;
  const chain = [pick.name, ...(pick.fallbacks ?? [])];
  return chain.length > 1 ? chain : pick.name;
}

/**
 * The answer slot's single-provider counterpart to {@link slotChoiceValue}.
 *
 * @param pick - The user's choice for the answer slot.
 * @returns The provider name, or `null` for disabled.
 */
function singleSlotChoiceValue(pick: SlotChoice): string | null {
  if (pick.keep !== undefined) return Array.isArray(pick.keep) ? pick.keep.join(" → ") : pick.keep;
  return pick.name ?? null;
}

/** One row of a slot prompt: a pick, under the label it is offered as. */
interface SlotEntry extends SlotChoice {
  label: string;
}

/** The context of one slot prompt: the session, the slot, and the config as loaded. */
interface SlotEntriesOptions {
  session: WebboxSession;
  tool: ProviderTool;
  current: WebToolsConfig;
  metas: ProviderDefinition[];
  slot: SlotResolution;
  stored: string | string[] | undefined;
}

/**
 * The row for the slot's current provider, with its fallback chain.
 *
 * @param options - The prompt context, metadata, and resolution for this slot.
 * @returns The selectable row, including its fallback chain when any.
 */
function currentSlotEntry(options: {
  session: WebboxSession;
  tool: ProviderTool;
  current: WebToolsConfig;
  currentMeta: ProviderDefinition;
  slot: SlotResolution;
}): SlotEntry {
  const { session, tool, current, currentMeta, slot } = options;
  const fallbacks = slot.kind === "provider" ? providerChainOf(slot.provider).slice(1) : undefined;
  const baseLabel = slotLabel(session, currentMeta, current, tool);
  const chainSuffix = fallbacks?.length
    ? ` — chain: ${[currentMeta.name, ...fallbacks].join(" → ")}`
    : "";
  return { name: currentMeta.name, fallbacks, label: `${baseLabel}${chainSuffix}` };
}

/**
 * The rows offered for one slot, in display order.
 *
 * @param options - The slot's context, metadata, resolution and stored value.
 * @returns The rows offered in the prompt.
 */
function buildSlotEntries(options: SlotEntriesOptions): SlotEntry[] {
  const { session, tool, current, metas, slot, stored } = options;
  const currentMeta =
    slot.kind === "provider"
      ? metas.find((candidate) => candidate.name === slot.provider.name)
      : undefined;

  const entries: SlotEntry[] = [];
  if (slot.kind === "invalid" && stored !== undefined) {
    // The stored value cannot serve this slot. Keeping it is explicit, and it
    // is the pre-selected row: an accidental Enter must not disable the tool.
    entries.push({ keep: stored, label: `(keep invalid: ${slot.problem})` });
  }
  if (currentMeta) {
    entries.push(currentSlotEntry({ session, tool, current, currentMeta, slot }));
  }
  entries.push({ label: disabledChoice(tool) });
  for (const meta of metas) {
    if (meta.name !== currentMeta?.name)
      entries.push({ name: meta.name, label: slotLabel(session, meta, current, tool) });
  }
  return entries;
}

function slotChoiceFromEntry(entry: SlotEntry): SlotChoice {
  return entry.keep === undefined
    ? { name: entry.name, fallbacks: entry.fallbacks }
    : { keep: entry.keep };
}

/**
 * Asks which provider a tool should use, current value first so Enter keeps it.
 *
 * A slot that cannot use its configured value is shown as such, and keeping it
 * is the first row: the user is choosing to fix it or to leave it broken, never
 * to have it quietly rewritten.
 *
 * @param ctx - The command context the prompt goes through.
 * @param session - The session, for the catalog and the `(configured)` markers.
 * @param tool - The tool whose slot is being configured.
 * @param current - The config as loaded, for the current value and the markers.
 * @returns The pick, or `undefined` when the user cancelled.
 */
async function chooseSlot(
  ctx: ExtensionCommandContext,
  session: WebboxSession,
  tool: ProviderTool,
  current: WebToolsConfig,
): Promise<SlotChoice | undefined> {
  // Each slot lists only the providers that declare its capability, so a
  // search-only provider cannot appear in the fetch slot.
  const metas = session.catalog.metas.filter((meta) => meta[tool] !== undefined);
  const slot = resolveSlot(session.catalog, current, tool);
  const stored = storedSlotValue(current, tool) ?? undefined;
  const entries = buildSlotEntries({ session, tool, current, metas, slot, stored });

  const labels = disambiguate(entries);
  const selected = await ctx.ui.select(SLOT_TITLES[tool], labels, {});
  if (isNullOrUndef(selected)) return undefined;

  // An unlisted answer means the prompt and the picker disagree; treat it as a
  // cancel instead of silently keeping a value the user did not choose.
  const entry = entries[labels.indexOf(selected)];
  if (!entry) return undefined;
  return slotChoiceFromEntry(entry);
}

/**
 * Renders each entry's label, appending the provider name when labels collide
 * so the selected string maps back to exactly one row. A generated
 * label can itself collide with a literal one, so the suffix grows until the
 * label is unique.
 *
 * @param entries - The rows to render.
 * @returns One label per row, in order.
 */
function disambiguate(entries: readonly SlotEntry[]): string[] {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1);

  const taken = new Set<string>();
  return entries.map((entry) => {
    let label = entry.label;
    if ((counts.get(entry.label) ?? 0) > 1 && entry.name) {
      label = `${entry.label} [${entry.name}]`;
      for (let n = 2; taken.has(label) || counts.has(label); n++) {
        label = `${entry.label} [${entry.name}#${n}]`;
      }
    }
    taken.add(label);
    return label;
  });
}

/**
 * The label shown for a provider in a slot prompt: set up, or what it still
 * needs. A provider that is not ready stays selectable — it can be configured
 * in the prompts that follow, and the tool reports the missing field before it
 * runs.
 *
 * @param session - The session, for the catalog.
 * @param meta - The provider metadata.
 * @param current - The config as loaded.
 * @param tool - The slot the provider is being offered for.
 * @returns The label, with its readiness for that slot.
 */
function slotLabel(
  session: WebboxSession,
  meta: ProviderDefinition,
  current: WebToolsConfig,
  tool: ProviderTool,
): string {
  const { ready, missing } = resolveProvider(meta, current, session.env).readiness(tool);
  if (ready) return `${meta.label} (configured)`;
  if (missing.length === 0) return meta.label;
  return `${meta.label} (no ${missing.map(requirementNoun).join(", no ")})`;
}

/** One field prompt's answer: keep what is stored, clear it, or replace it. */
type FieldAnswer = { kind: "keep" } | { kind: "clear" } | { kind: "set"; value: string };

/**
 * Asks for one field and parses the answer: empty keeps what is stored, `-`
 * clears it, and cancelling abandons the save.
 *
 * @param ctx - The command context the prompt goes through.
 * @param title - What is being asked, naming the field but never its value.
 * @param state - What an empty answer does; the title carries it.
 * @returns The answer, or `undefined` when the user cancelled.
 */
async function askField(
  ctx: ExtensionCommandContext,
  title: string,
  state: FieldState,
): Promise<FieldAnswer | undefined> {
  const input = await ctx.ui.input(`${title}${FIELD_HINTS[state]}`);
  if (isNullOrUndef(input)) return undefined;
  const value = input.trim();
  if (value === "") return { kind: "keep" };
  if (value === "-") return { kind: "clear" };
  return { kind: "set", value };
}

/**
 * Says a value comes from the environment, where it cannot be overridden.
 *
 * @param ctx - The command context the notice goes through.
 * @param noun - The field, named the way its prompt names it.
 * @param envVar - The variable that holds the value.
 */
function reportEnvValue(ctx: ExtensionCommandContext, noun: string, envVar: string): void {
  ctx.ui.notify(`${noun} is set by ${envVar}. Unset it to edit here.`, "info");
}

/** The shared context of a provider's setup prompts. */
interface ProviderSetupOptions {
  ctx: ExtensionCommandContext;
  session: WebboxSession;
  draft: ConfigDraft;
  meta: ProviderDefinition;
  slots: ReadonlySet<ProviderTool>;
}

/**
 * Asks for the fields this provider declares, and writes what the user chose
 * into `draft`. A field whose value comes from the environment is reported
 * rather than asked for, and a provider that declares nothing asks nothing.
 *
 * @param options - The prompt context, the draft to mutate, and the slots that
 *   chose this provider; a URL declared for another capability is not asked for.
 * @returns False when the user cancelled or a new URL was refused, so the caller
 *   drops the save either way.
 */
async function collectProviderSetup(options: ProviderSetupOptions): Promise<boolean> {
  const { ctx, session, draft, meta, slots } = options;
  if (!meta.connection) return true;
  if (!(await setupBaseUrls(options))) return false;
  if (!(await setupApiKey(ctx, session, draft, meta))) return false;

  // Still selectable, and still saved: what it needs is reported now and again
  // before the tool runs, so an unfinished provider never reads as a broken one.
  // Only the capabilities these slots would use are reported: a URL declared
  // for the other one is not something this flow asked for, and naming it here
  // would point at a fix the flow cannot perform.
  const { missing } = resolveProvider(meta, draft.current, session.env).readinessAll;
  const unmet = missing.filter(
    (requirement) => requirement.tool === undefined || slots.has(requirement.tool),
  );
  if (unmet.length > 0) ctx.ui.notify(missingRequirementMessage(meta.name, unmet), "error");
  return true;
}

interface BaseUrlScopeOptions extends ProviderSetupOptions {
  spec: BaseUrlSpec | undefined;
  scope: ProviderTool | undefined;
}

/**
 * Reports a base URL that comes from the environment, where it cannot be
 * overridden from here.
 *
 * @param ctx - The command context the notice goes through.
 * @param noun - The field, named the way its prompt names it.
 * @param resolved - The resolved base URL to report.
 * @returns True when the environment supplied the value and nothing is asked.
 */
function handleEnvBaseUrl(
  ctx: ExtensionCommandContext,
  noun: string,
  resolved: ResolvedValue,
): boolean {
  if (!resolved.envVar) return false;
  if (resolved.problem) {
    ctx.ui.notify(
      `${noun} in ${resolved.envVar} is not an http(s) URL. Fix it there; it cannot be overridden here.`,
      "error",
    );
  } else {
    reportEnvValue(ctx, noun, resolved.envVar);
  }
  return true;
}

/**
 * Asks for one base URL scope and writes what the user chose into `draft`.
 *
 * @param options - The prompt context and the declaration scope to edit.
 * @returns False when the user cancelled or a new URL was refused.
 */
async function setupBaseUrlScope(options: BaseUrlScopeOptions): Promise<boolean> {
  const { ctx, session, draft, meta, spec, scope } = options;
  const resolved = resolveProvider(meta, draft.current, session.env).connection(scope).baseUrl;
  const noun = `${meta.label}${scope ? ` ${scope}` : ""} base URL`;
  // A value from the environment cannot be overridden from here: it would
  // shadow whatever is typed. A broken one is named where it lives, because
  // the fix is in that variable and not in this prompt.
  if (handleEnvBaseUrl(ctx, noun, resolved)) return true;
  if (resolved.problem) {
    ctx.ui.notify(
      `${noun} in the config is not an http(s) URL. Enter a new one, or - to clear it.`,
      "error",
    );
  }
  // The URL is never echoed: it can carry credentials, and what a prompt needs
  // to say is whether one is set.
  const state: FieldState =
    resolved.source === "config" ? "saved" : resolved.value ? "default" : "unset";
  const answer = await askField(ctx, noun, state);
  if (!answer) return false;
  if (answer.kind === "set" && !isHttpUrl(answer.value)) {
    // Refuse here rather than at call time: an adapter built on `fetch`
    // supports nothing else, and a saved URL that cannot work would only be
    // reported once a tool ran.
    ctx.ui.notify(`${noun} must be a valid HTTP or HTTPS URL. No changes saved.`, "error");
    return false;
  }
  if (answer.kind !== "keep") {
    draft.setBaseUrl(meta.name, spec, scope, answer.kind === "set" ? answer.value : undefined);
  }
  return true;
}

/**
 * Asks for the base URLs the provider declares for the scopes it was picked for.
 *
 * @param options - The prompt context, the draft to mutate, and the slots that
 *   chose the provider, which decide what is asked for.
 * @returns False when the user cancelled, or when a new URL was refused.
 */
async function setupBaseUrls(options: ProviderSetupOptions): Promise<boolean> {
  const { meta, slots } = options;
  const spec = meta.connection?.baseUrl;
  // The shorthand answers for every capability and is asked once; a split
  // declaration is asked per capability the chosen slots actually use.
  const scopes = baseUrlScopes(spec).filter((scope) => scope === undefined || slots.has(scope));
  for (const scope of scopes) {
    if (!(await setupBaseUrlScope({ ...options, spec, scope }))) return false;
  }
  return true;
}

/**
 * Asks for the provider's API key, when it declares one.
 *
 * @param ctx - The command context the prompts and notices go through.
 * @param session - The session, for the catalog the resolver needs.
 * @param draft - The config being built; mutated in place.
 * @param meta - The provider being set up.
 * @returns False when the user cancelled, so the caller can drop the save.
 */
async function setupApiKey(
  ctx: ExtensionCommandContext,
  session: WebboxSession,
  draft: ConfigDraft,
  meta: ProviderDefinition,
): Promise<boolean> {
  const declared = meta.connection?.apiKey;
  if (!declared) return true;

  const noun = `${meta.label} API key`;
  const resolved = resolveProvider(meta, draft.current, session.env).apiKey;
  if (resolved.envVar) {
    reportEnvValue(ctx, noun, resolved.envVar);
    return true;
  }

  const title = `${noun}${declared.required ? "" : " (optional)"}`;
  const answer = await askField(ctx, title, resolved.value ? "saved" : "unset");
  if (!answer) return false;
  if (answer.kind !== "keep") {
    draft.setApiKey(meta.name, answer.kind === "set" ? answer.value : undefined);
  }
  return true;
}

/**
 * The success message: every slot, so "fetch is now off" is visible without
 * reading the file.
 *
 * @param session - The session, for the display labels.
 * @param picks - The choice made for each slot.
 * @returns One line naming what was selected.
 */
function describeSelection(
  session: WebboxSession,
  picks: Record<ProviderTool, SlotChoice>,
): string {
  // A kept error is its own outcome: neither a provider nor a disabled tool,
  // and saying "disabled" here would contradict the file and `/webbox status`.
  const label = (pick: SlotChoice): string => {
    if (pick.keep !== undefined) {
      return `invalid (kept: ${Array.isArray(pick.keep) ? pick.keep.join(" → ") : pick.keep})`;
    }
    if (pick.name === undefined) return "disabled";
    return [pick.name, ...(pick.fallbacks ?? [])]
      .map((name) => findProvider(session.catalog, name)?.label ?? name)
      .join(" → ");
  };
  const parts = PROVIDER_TOOLS.map((tool) => `${tool} = ${label(picks[tool])}`);
  return `Saved: ${parts.join(", ")} to ${session.store.paths.configFile}`;
}
