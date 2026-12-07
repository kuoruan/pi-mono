/**
 * The config file, written the way the extension reads it: one JSON object at
 * the resolved path, with its directory created first.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { getConfigPath } from "#src/config/config.ts";

/**
 * Writes the config file the next load will read.
 *
 * @param contents - The JSON value to persist.
 */
export function writeConfig(contents: unknown): void {
  const path = getConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(contents), "utf-8");
}
