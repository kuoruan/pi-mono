/**
 * `/webbox` — the command's surface: the subcommand table, the read-only
 * reports, dispatch, and the one save path.
 *
 * The interactive picker is `config-flow.ts`: this module decides what a word
 * means, when the command can run at all, and what a save does to the session.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import type { WebToolsConfig } from "#src/config/schema.ts";
import type { WebboxSession } from "#src/session.ts";

import { runProviderSetup } from "./config-flow.ts";
import { formatOverview, formatProviders, formatStatusReport } from "./show.ts";
import { HELP_TEXT, SUBCOMMANDS, type SubcommandName, USAGE } from "./subcommands.ts";

const WEB_TOOLS_COMMAND_NAME = "webbox";
const UNCHANGED_MESSAGE = "Web tools config unchanged";

/**
 * The subcommands that only read and print, by the word that selects them.
 *
 * Typed against the table, so adding a read-only subcommand without a renderer
 * is a compile error rather than a command that advertises itself and then
 * prints the usage line.
 */
type ReportRenderer = (c: WebToolsConfig, s: WebboxSession) => string;

const REPORTS = {
  status: formatStatusReport,
  providers: formatProviders,
  help: () => HELP_TEXT,
} satisfies Record<Exclude<SubcommandName, "config">, ReportRenderer>;

const REPORTS_BY_ACTION = new Map<string, ReportRenderer>(Object.entries(REPORTS));

/**
 * The renderer for a word, when it is one of the read-only subcommands.
 *
 * @param action - The word typed after `/webbox`.
 * @returns Its renderer, or `undefined` when it is `config` or not a subcommand.
 */
function reportFor(action: string): ReportRenderer | undefined {
  return REPORTS_BY_ACTION.get(action);
}

export function registerWebboxCommand(pi: ExtensionAPI, session: WebboxSession): void {
  pi.registerCommand(WEB_TOOLS_COMMAND_NAME, {
    description:
      "Configure the search, fetch and answer providers used by web_search, web_fetch and web_answer",
    // One level of completion: the subcommands themselves.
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
      const current = session.store.read();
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
        // A typo must not start rewriting the file.
        if (rest.length > 0) return ctx.ui.notify(USAGE, "warning");
        ctx.ui.notify(report(current, session), "info");
        return;
      }
      if (action !== "config" || rest.length > 0) return ctx.ui.notify(USAGE, "warning");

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
      if (outcome.kind === "refused") return;
      persistConfig({ session, ctx, next: outcome.config, summary: outcome.summary });
    },
  });
}
interface PersistConfigOptions {
  /** The session a same-set save updates. */
  session: WebboxSession;
  /** The command context the notification goes through. */
  ctx: ExtensionCommandContext;
  /** The config to write. */
  next: WebToolsConfig;
  /** The saved selection summary for this branch. */
  summary: string;
}

/**
 * Persists a `/webbox` change and reports exactly what happened.
 *
 * The single save path: it owes an honest failure message (never "Saved …"
 * after a failed write). Only after a successful write does it hand the config
 * to the session, which applies a same-set save and reports a changed tool set
 * as needing a restart.
 *
 * @param options - The save's session, context, config and summary.
 */
function persistConfig(options: PersistConfigOptions): void {
  const { session, ctx, next, summary } = options;
  if (!session.store.write(next)) {
    ctx.ui.notify(
      `Failed to save web tools config to ${session.store.paths.configFile} — the file could not be written`,
      "error",
    );
    return;
  }

  const savedMessage = `Saved: ${summary} to ${session.store.paths.configFile}`;
  const change = session.applySavedConfig(next);
  if (change.toolsChanged) {
    ctx.ui.notify(`${savedMessage}. Restart Pi for the tool set to change`, "info");
    return;
  }
  ctx.ui.notify(savedMessage, "info");
}
