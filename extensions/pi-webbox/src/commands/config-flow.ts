/**
 * `/webbox config`'s flow: pick a provider for each tool, ask for what it
 * declares, and answer with what to save. One entry, `runProviderSetup`, so the
 * command module keeps the dispatch and this module keeps the questions.
 *
 * Which fields to ask for comes from the provider's `connection` declaration,
 * masking from the config layer, and persistence from the command module. A
 * field whose value comes from the environment is reported, not asked for: a
 * value typed here would be shadowed by the variable and would never take
 * effect.
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { findProvider } from "#src/catalog/registry.ts";
import type { ProviderMeta, ProviderTool } from "#src/catalog/types.ts";
import {
  applyBaseUrlEdit,
  baseUrlScopes,
  configuredBaseUrlEntry,
  type ConfiguredBaseUrl,
} from "#src/config/base-urls.ts";
import { getConfigPath, readConfig } from "#src/config/config.ts";
import { resolveApiKey, resolveBaseUrl } from "#src/config/credentials.ts";
import { maskApiKey } from "#src/config/mask.ts";
import {
  missingRequirementMessage,
  providerReadiness,
  providerReadinessForAll,
  requirementNoun,
} from "#src/config/readiness.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import { resolveSlot, resolveToolScope, storedSlotValue } from "#src/config/slots.ts";
import { PROVIDER_TOOLS } from "#src/constants.ts";
import type { WebboxSession } from "#src/session.ts";
import { sessionChange } from "#src/session.ts";
import { isHttpUrl } from "#src/support/url.ts";

const CONFIG_PATH = getConfigPath();

// One prompt per slot, and each one says what the choice does. The answer slot
// carries the warning because it is the one that spends a model call.
const SLOT_TITLES: Record<ProviderTool, string> = {
  search: "Search provider",
  fetch: "Fetch provider",
  answer: "Answer provider (off unless chosen)",
};

/** What the flow produced: a config to save, a cancellation, or a refusal. */
export type SetupOutcome =
  | { kind: "saved"; config: WebToolsConfig; message: string; toolsChanged: boolean }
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
  const current = readConfig();

  const search = await chooseSlot(ctx, session, "search", current);
  if (!search) return { kind: "cancelled" };
  const fetch = await chooseSlot(ctx, session, "fetch", current);
  if (!fetch) return { kind: "cancelled" };
  const answer = await chooseSlot(ctx, session, "answer", current);
  if (!answer) return { kind: "cancelled" };
  const picks = { search, fetch, answer } satisfies Record<ProviderTool, SlotChoice>;

  const draft: WebToolsConfig = { ...current };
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
      return { kind: "failed", message: `Unknown provider "${name}" in ${CONFIG_PATH}` };
    }
    if (!(await collectProviderSetup(ctx, session, draft, meta, tools))) {
      return { kind: "cancelled" };
    }
  }

  // Every slot is always written, `null` included: an omitted field means
  // "default" (ADR 0002), so leaving one out would not express "disabled".
  // A broken slot the user did not fix keeps the value that broke it, so
  // pressing Enter never turns a reported error into a silent `null`.
  const next: WebToolsConfig = {
    ...draft,
    provider: {
      search: picks.search.keep ?? picks.search.name ?? null,
      fetch: picks.fetch.keep ?? picks.fetch.name ?? null,
      answer: picks.answer.keep ?? picks.answer.name ?? null,
    },
  };

  // Only the tool set needs a restart: a provider change within the same set
  // applies now, because the tools read their binding from the session.
  const { toolsChanged } = sessionChange(session, resolveToolScope(session.catalog, next));
  return {
    kind: "saved",
    config: next,
    message: describeSelection(session, picks),
    toolsChanged,
  };
}

/**
 * What the user picked for one slot: a provider name, nothing (disabled), or
 * the value already stored, kept as-is because it is broken.
 */
interface SlotChoice {
  name?: string;
  /** The stored value to keep untouched — a slot error the user did not fix. */
  keep?: string;
}

/** One row of a slot prompt. */
interface SlotEntry {
  name?: string;
  keep?: string;
  label: string;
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
  const metas = session.catalog.metas.filter((meta) => meta.capabilities[tool]);
  const slot = resolveSlot(session.catalog, current, tool);
  const stored = storedSlotValue(current, tool) ?? undefined;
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
    entries.push({ name: currentMeta.name, label: slotLabel(session, currentMeta, current, tool) });
  }
  entries.push({ label: disabledChoice(tool) });
  for (const meta of metas) {
    if (meta.name !== currentMeta?.name)
      entries.push({ name: meta.name, label: slotLabel(session, meta, current, tool) });
  }

  const labels = disambiguate(entries);
  const selected = await ctx.ui.select(SLOT_TITLES[tool], labels, {});
  if (selected === undefined || selected === null) return undefined;

  // An unlisted answer means the prompt and the picker disagree; treat it as a
  // cancel instead of silently keeping a value the user did not choose.
  const entry = entries[labels.indexOf(selected)];
  if (!entry) return undefined;
  return entry.keep === undefined ? { name: entry.name } : { keep: entry.keep };
}

/**
 * Renders each entry's label, appending the provider name when two labels
 * collide so the selected string maps back to exactly one row. A generated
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
 * afterwards, and the tool reports the missing field before it runs.
 *
 * @param session - The session, for the catalog.
 * @param meta - The provider metadata.
 * @param current - The config as loaded.
 * @param tool - The slot the provider is being offered for.
 * @returns The label, with its readiness for that slot.
 */
function slotLabel(
  session: WebboxSession,
  meta: ProviderMeta,
  current: WebToolsConfig,
  tool: ProviderTool,
): string {
  const { ready, missing } = providerReadiness(session.catalog, meta, current, tool);
  if (ready) return `${meta.label} (configured)`;
  if (missing.length === 0) return meta.label;
  return `${meta.label} (no ${missing.map(requirementNoun).join(", no ")})`;
}

/** One field prompt's answer: keep what is stored, clear it, or replace it. */
type FieldAnswer = { kind: "keep" } | { kind: "clear" } | { kind: "set"; value: string };

/**
 * Reads one field prompt's answer. Empty means "keep", `-` means "clear", and a
 * cancellation means the save is abandoned.
 *
 * @param input - What the prompt resolved with.
 * @returns The answer, or `undefined` when the user cancelled.
 */
function readAnswer(input: string | null | undefined): FieldAnswer | undefined {
  if (input === undefined || input === null) return undefined;
  const value = input.trim();
  if (value === "") return { kind: "keep" };
  if (value === "-") return { kind: "clear" };
  return { kind: "set", value };
}

/**
 * Asks for the fields this provider declares, and writes what the user chose
 * into `draft`. A field whose value comes from the environment is reported
 * rather than asked for, and a provider that declares nothing asks nothing.
 *
 * @param ctx - The command context the prompts and notices go through.
 * @param session - The session, for the catalog the resolver needs.
 * @param draft - The config being built; mutated in place.
 * @param meta - The provider being set up.
 * @param slots - The slots that chose this provider; a URL declared for another
 *   capability is not asked for.
 * @returns False when the user cancelled, so the caller can drop the save.
 */
async function collectProviderSetup(
  ctx: ExtensionCommandContext,
  session: WebboxSession,
  draft: WebToolsConfig,
  meta: ProviderMeta,
  slots: ReadonlySet<ProviderTool>,
): Promise<boolean> {
  const connection = meta.connection;
  if (!connection) return true;

  // Reads use own properties only (a name like `__proto__` must resolve from
  // the file, not from `Object.prototype`), so writes define one explicitly
  // instead of assigning through the prototype chain.
  const writeField = <T extends Record<string, unknown>>(
    field: T,
    value: T[string] | undefined,
  ): T => {
    const map: T = { ...field };
    if (value === undefined) delete map[meta.name];
    else
      Object.defineProperty(map, meta.name, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return map;
  };
  const writeKey = (value: string | undefined): void => {
    draft.apiKeys = writeField(draft.apiKeys ?? {}, value);
  };
  const writeBaseUrl = (value: ConfiguredBaseUrl | undefined): void => {
    draft.baseUrls = writeField(draft.baseUrls ?? {}, value);
  };

  // One declaration covers every capability, or one per capability; an answer
  // is stored under the capability that will use it.
  const spec = connection.baseUrl;

  // The write rule lives with the read rule: what a stored string means for a
  // split declaration is decided in one place.
  const writeUrl = (tool: ProviderTool | undefined, value: string | undefined): void => {
    writeBaseUrl(applyBaseUrlEdit(configuredBaseUrlEntry(draft, meta.name), spec, tool, value));
  };

  // One prompt per declared URL. The shorthand answers the same for every capability,
  // so it is asked once; a split declaration is asked per capability the chosen
  // slots actually use.
  const prompts = baseUrlScopes(spec).filter((scope) => scope === undefined || slots.has(scope));
  for (const scope of prompts) {
    const resolved = resolveBaseUrl(session.catalog, meta.name, draft, scope);
    const noun = `${meta.label}${scope ? ` ${scope}` : ""} base URL`;
    if (resolved.problem) {
      ctx.ui.notify(
        `${noun} from ${resolved.source} is not an http(s) URL; set a new one or unset it`,
        "error",
      );
    }
    if (resolved.envVar) {
      // An environment value cannot be overridden from here: it would shadow
      // whatever is typed.
      ctx.ui.notify(
        `${noun} comes from ${resolved.envVar}; unset it to configure one here`,
        "info",
      );
      continue;
    }
    // The URL is never echoed: it can carry credentials, and what a prompt
    // needs to say is whether one is set.
    const stored = resolved.source === "config";
    const placeholder = stored
      ? "Press Enter to keep the current URL, type - to clear, or type a new URL"
      : !resolved.value
        ? "Enter the base URL"
        : "Press Enter to use the default URL, or type a URL";
    const answer = readAnswer(await ctx.ui.input(noun, placeholder));
    if (!answer) return false;
    if (answer.kind === "clear") writeUrl(scope, undefined);
    if (answer.kind === "set") {
      // Refuse here rather than at call time: an adapter built on `fetch`
      // supports nothing else, and a saved URL that cannot work would only be
      // reported once a tool ran.
      if (!isHttpUrl(answer.value)) {
        ctx.ui.notify(`${noun} must be an http:// or https:// URL — nothing saved`, "error");
        return false;
      }
      writeUrl(scope, answer.value);
    }
  }

  const declaredKey = connection.apiKey;
  if (declaredKey) {
    const resolved = resolveApiKey(session.catalog, meta.name, draft);
    if (resolved.envVar) {
      ctx.ui.notify(
        `${meta.label} API key comes from ${resolved.envVar}; unset it to configure one here`,
        "info",
      );
    } else {
      const existing = resolved.value;
      const answer = readAnswer(
        await ctx.ui.input(
          `${meta.label} API key${declaredKey.required ? "" : " (optional)"}`,
          existing
            ? `Press Enter to keep current (${maskApiKey(existing)}), type - to clear, or type a new key`
            : "Press Enter to leave unset, or type a key",
        ),
      );
      if (!answer) return false;
      if (answer.kind === "clear") writeKey(undefined);
      if (answer.kind === "set") writeKey(answer.value);
    }
  }

  // Still selectable, and still saved: what it needs is reported now and again
  // before the tool runs, so an unfinished provider never reads as a broken one.
  // Only the capabilities these slots would use are reported: a URL declared
  // for the other one is not something this flow asked for, and naming it here
  // would point at a fix the flow cannot perform.
  const { missing } = providerReadinessForAll(session.catalog, meta, draft);
  const unmet = missing.filter(
    (requirement) => requirement.tool === undefined || slots.has(requirement.tool),
  );
  if (unmet.length > 0) ctx.ui.notify(missingRequirementMessage(meta.name, unmet), "error");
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
  // Three outcomes, not two: a kept error is neither a provider nor a disabled
  // tool, and saying "disabled" here would contradict the file and `/webbox status`.
  const label = (pick: SlotChoice): string => {
    if (pick.keep !== undefined) return `invalid (kept: ${pick.keep})`;
    if (pick.name === undefined) return "disabled";
    return findProvider(session.catalog, pick.name)?.label ?? pick.name;
  };
  const parts = PROVIDER_TOOLS.map((tool) => `${tool} = ${label(picks[tool])}`);
  return `Saved: ${parts.join(", ")} to ${CONFIG_PATH}`;
}
