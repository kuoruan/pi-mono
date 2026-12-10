/**
 * Where this extension's config lives, and the one typed reader/writer over it.
 * The file is global only, and the read path never throws: a broken file must
 * not take the tools down.
 */

import { join } from "node:path";

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import { loadJsonFile, saveJsonFile } from "./json-file.ts";
import { salvageConfig } from "./salvage.ts";
import { type WebToolsConfig, WebToolsConfigSchema } from "./schema.ts";

/**
 * Name of the directory this extension owns inside the agent dir. Short name,
 * not the package name: unlike `extensions/`, this path is not on Pi's discovery
 * scan, so a module dropped here never runs behind the extension's back.
 */
const EXTENSION_DIR_NAME = "webbox";

/**
 * The directory this extension owns inside the agent dir. Short name, not the
 * package name: unlike `extensions/`, this path is not on Pi's discovery scan,
 * so a module dropped here is never executed behind the extension's back.
 *
 * @returns `<agent-dir>/webbox`, holding the config file and the provider modules.
 */
export function getExtensionDir(): string {
  return join(getAgentDir(), EXTENSION_DIR_NAME);
}

/**
 * Global only, and outside Pi's extension directory: the file holds provider
 * API keys, and a project-level layer would put them in a directory people
 * commit.
 */
const CONFIG_PATH = join(getExtensionDir(), "config.json");

/**
 * Where this package's config lives: `<agent-dir>/webbox/config.json`.
 *
 * @returns The absolute config path.
 */
export function getConfigPath(): string {
  return CONFIG_PATH;
}

/**
 * Reads the config, degrading to the defaults a missing or malformed file
 * implies. Never throws: a broken file must not take the tools down.
 *
 * @returns The loaded config, salvage-checked per field.
 */
export function readConfig(): WebToolsConfig {
  const raw = loadJsonFile<Record<string, unknown>>(CONFIG_PATH);
  if (Value.Check(WebToolsConfigSchema, raw)) return raw as WebToolsConfig;
  // Field-level salvage: one broken field must not cost the others.
  return salvageConfig(raw) ?? ({} as WebToolsConfig);
}

export function writeConfig(c: WebToolsConfig): boolean {
  return saveJsonFile(CONFIG_PATH, c);
}
