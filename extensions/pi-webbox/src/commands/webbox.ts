/**
 * `/webbox` — the command's surface: the subcommand table, the read-only
 * reports, dispatch, and the one save path.
 *
 * The interactive picker is `config-flow.ts`: this module decides what a word
 * means, when the command can run at all, and what a save does to the session.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { getConfigPath, readConfig, writeConfig } from "#src/config/config.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import type { WebboxSession } from "#src/session.ts";
import { bindSession } from "#src/session.ts";
import { registerWebSearchTool } from "#src/tools/web-search.ts";

import { runProviderSetup } from "./config-flow.ts";
import { formatOverview, formatProviders, formatStatusReport } from "./show.ts";
import { HELP_TEXT, SUBCOMMANDS, type SubcommandName, USAGE } from "./subcommands.ts";

const CONFIG_PATH = getConfigPath();
const WEB_TOOLS_COMMAND_NAME = "webbox";
const UNCHANGED_MESSAGE = "Web search config unchanged";

/**
 * Prints the usage line for a malformed invocation, and never falls back to the
 * configuration flow: a typo must not start rewriting the file.
 *
 * @param ctx - The command context the message goes through.
 */
function warnUsage(ctx: ExtensionCommandContext): void {
  ctx.ui.notify(USAGE, "warning");
}
/**
 * The subcommands that only read and print, by the word that selects them.
 *
 * Typed against the table, so adding a read-only subcommand without a renderer
 * is a compile error rather than a command that advertises itself and then
 * prints the usage line.
 */
const REPORTS = {
  status: formatStatusReport,
  providers: formatProviders,
  help: () => HELP_TEXT,
} satisfies Record<
  Exclude<SubcommandName, "config">,
  (c: WebToolsConfig, s: WebboxSession) => string
>;

/**
 * The renderer for a word, when it is one of the read-only subcommands.
 *
 * @param action - The word typed after `/webbox`.
 * @returns Its renderer, or `undefined` when it is `config` or not a subcommand.
 */
function reportFor(action: string): ((c: WebToolsConfig, s: WebboxSession) => string) | undefined {
  return action in REPORTS ? REPORTS[action as keyof typeof REPORTS] : undefined;
}

export function registerWebSearchConfigCommand(pi: ExtensionAPI, session: WebboxSession): void {
  pi.registerCommand(WEB_TOOLS_COMMAND_NAME, {
    description: "Configure the search and fetch providers used by web_search and web_fetch",
    // One level of completion: the subcommands themselves. None of them takes an
    // argument, so a second word suggests nothing.
    getArgumentCompletions: (prefix) => {
      // A trailing space, or a second word, means the first one is settled and
      // no subcommand takes an argument: suggest nothing.
      const [first, ...rest] = prefix.trimStart().split(/\s+/);
      if (rest.length > 0) return null;
      return SUBCOMMANDS.filter((command) => command.name.startsWith(first)).map((command) => ({
        value: command.name,
        label: command.name,
        description: command.description,
      }));
    },
    handler: async (args, ctx) => {
      const current = readConfig();
      const [action, ...rest] = args.trim().split(/\s+/).filter(Boolean);

      // The read-only entries answer before the interactive check: they need no
      // dialog, so a session without one can still resolve them. `ui.notify` is
      // the command's only output channel, though, and a non-interactive host
      // makes it a no-op — nothing is printed there, and nothing is written.
      if (action === undefined) {
        ctx.ui.notify(formatOverview(current, session), "info");
        return;
      }
      const report = reportFor(action);
      if (report) {
        if (rest.length > 0) return warnUsage(ctx);
        ctx.ui.notify(report(current, session), "info");
        return;
      }
      if (action !== "config" || rest.length > 0) return warnUsage(ctx);

      if (!ctx.hasUI) {
        ctx.ui.notify(
          `/${WEB_TOOLS_COMMAND_NAME} config requires interactive mode; /${WEB_TOOLS_COMMAND_NAME} status reports the current setup`,
          "error",
        );
        return;
      }

      const outcome = await runProviderSetup(session, ctx);
      if (outcome.kind === "cancelled") {
        ctx.ui.notify(UNCHANGED_MESSAGE, "info");
        return;
      }
      if (outcome.kind === "failed") {
        ctx.ui.notify(outcome.message, "error");
        return;
      }
      persistConfig(pi, session, ctx, outcome.config, outcome.message, outcome.toolsChanged);
    },
  });
}
/**
 * Persists a `/webbox` change and reports exactly what happened.
 *
 * The single save path: it owes an honest failure message (never "Saved …"
 * after a failed write), and — only when the tool set is unchanged — a search
 * schema refresh. A save that changes the set cannot unregister anything, so it
 * says a restart is needed instead.
 *
 * @param pi - The extension API, needed to re-register `web_search`.
 * @param session - The session a same-set save updates.
 * @param ctx - The command context the notification goes through.
 * @param next - The config to write.
 * @param savedMessage - The success notification for this branch.
 * @param changesTools - Whether the registered tool set differs from `next`.
 */
function persistConfig(
  pi: ExtensionAPI,
  session: WebboxSession,
  ctx: ExtensionCommandContext,
  next: WebToolsConfig,
  savedMessage: string,
  changesTools: boolean,
): void {
  if (!writeConfig(next)) {
    ctx.ui.notify(
      `Failed to save web search config to ${CONFIG_PATH} — disk write failed`,
      "error",
    );
    return;
  }

  if (changesTools) {
    ctx.ui.notify(`${savedMessage}. Restart Pi for the tool set to change`, "info");
    return;
  }

  // A save that keeps the tool set applies now: the tools read their binding
  // from the session, so updating it is enough — except for `web_search`, whose
  // provider enum is baked into the registered schema and has to be rebuilt
  // (Pi replaces a re-registered definition). A save that changes the set
  // leaves the session alone until the next load.
  bindSession(session, next);
  // The save just moved the bindings; the re-registered enum reads the new one.
  registerWebSearchTool(pi, session);
  ctx.ui.notify(savedMessage, "info");
}
