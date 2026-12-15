/**
 * The `provider` parameter the tools share: which names one call may take,
 * and what choosing one changes.
 *
 * The enum is built from the config at registration time, so a save that keeps
 * the tool set must refresh the registered schema to give the model the new
 * list (Pi replaces a re-registered definition). A tool whose capability
 * nothing serves gets no parameter at all — an empty literal union would be an
 * argument the model must not pass.
 */

import { Type, type TSchema } from "typebox";

import type { ProviderTool } from "#src/catalog/types.ts";
import type { VisibleProviderNames } from "#src/config/instantiate.ts";

/** A tool that takes a per-call `provider`, as the model sees its name. */
export type ProviderParamTool = `web_${ProviderTool}`;

/**
 * Why only `web_fetch` carries a cost note: its default, the built-in `http`
 * provider, fetches locally under the host guard, so a per-call `provider` can
 * move the call onto a metered vendor.
 */
const TOOL_NOTES: Partial<Record<ProviderParamTool, string>> = {
  web_fetch:
    " `http` fetches the page locally under the host guard; a vendor fetches it itself and may bill the call.",
};

/**
 * The `provider` property to spread into a tool's parameter object.
 *
 * Offered only when the call has a choice: with nothing else able to serve the
 * capability, the only name the parameter could take is the provider the call
 * would use anyway, and a schema that invites it costs tokens on every request
 * to say nothing.
 *
 * @param visible - The names this tool may offer, and the binding behind them.
 * @param tool - The tool the parameter belongs to.
 * @returns The property, or nothing when there is no other provider to choose.
 */
export function providerParameter(
  visible: VisibleProviderNames,
  tool: ProviderParamTool,
): { provider?: TSchema } {
  if (!visible.names.some((name) => name !== visible.active.name)) return {};
  return {
    // A plain string enum rather than a union of literals: `anyOf`/`const` is the
    // shape Google's API and others reject, and the schema is sent to whichever
    // model the user runs. Same values, same order, same description.
    provider: Type.Optional(
      Type.Unsafe<string>({
        type: "string",
        enum: [...visible.names],
        description: providerSelectionDescription(visible, tool),
      }),
    ),
  };
}

/**
 * The parameter's description: what it overrides, which names it accepts, and
 * what a call does when the named provider is not set up.
 *
 * @param visible - The names to advertise, the active one first.
 * @param tool - The tool the parameter belongs to.
 * @returns The description text for the tool schema.
 */
function providerSelectionDescription(
  visible: VisibleProviderNames,
  tool: ProviderParamTool,
): string {
  return (
    "Provider for this call, instead of the configured one. " +
    `One of: ${visible.names.join(", ")}. ` +
    `Omitted, the call uses ${visible.active.name} (${visible.active.source}). ` +
    "A provider whose key or URL is missing throws; nothing falls back." +
    (TOOL_NOTES[tool] ?? "")
  );
}
