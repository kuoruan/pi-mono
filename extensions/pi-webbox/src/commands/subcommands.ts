/**
 * The `/webbox` command surface: the subcommands it answers, described once.
 *
 * Usage, help and completions are rendered from this table, so adding a
 * subcommand cannot leave one of them behind. Dispatch stays in the handler:
 * what a subcommand *is* belongs here, what it *does* belongs with the code.
 */

/** One subcommand, as the completion list and the help text describe it. */
export interface Subcommand {
  /** The word typed after `/webbox`. */
  name: string;
  /** What it reports or changes, in one line. */
  description: string;
}

/** In the order the overview lists them: read-only first, the one that writes last. */
export const SUBCOMMANDS = [
  { name: "status", description: "full report: slots, credentials, proxy, modules, interceptors" },
  { name: "config", description: "pick a provider per tool and enter its fields" },
  { name: "providers", description: "every provider, its capabilities and what it needs" },
  { name: "help", description: "these commands, and when a saved change takes effect" },
] as const satisfies readonly Subcommand[];

/** Every word the handler must answer — derived, so a new row cannot skip it. */
export type SubcommandName = (typeof SUBCOMMANDS)[number]["name"];

/** What an unrecognised or incomplete invocation prints. */
export const USAGE = `Usage: /webbox, ${SUBCOMMANDS.map((c) => `/webbox ${c.name}`).join(", ")}`;

/** What `/webbox help` prints. */
export const HELP_TEXT = [
  "Commands:",
  `  /webbox            current providers (read-only)`,
  ...SUBCOMMANDS.map((c) => `  /webbox ${c.name.padEnd(10)} ${c.description}`),
  "A save that keeps the tool set applies immediately; one that adds or drops a tool takes effect after you restart Pi.",
].join("\n");
