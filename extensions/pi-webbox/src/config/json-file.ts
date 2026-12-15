/**
 * The one JSON-file reader/writer for this extension's config.
 *
 * A missing, malformed or non-object file reads as `{}`; a save returns `false`
 * on any filesystem failure, because every caller shows a "Saved …" notice and
 * must not lie on a full disk or a read-only mount. Plain JSON, not JSONC: the
 * file is written by `/webbox` and read back by one schema.
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { isRecord } from "#src/support/values.ts";

/** Config files hold API keys: owner read/write only. */
const CONFIG_FILE_MODE = 0o600;

/**
 * Reads a JSON file as an object.
 *
 * @param path - The file to read.
 * @returns The parsed object, or `{}` when the file is missing, unreadable or
 *   does not hold an object.
 */
export function loadJsonFile(path: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    return isRecord(parsed) ? parsed : {};
  } catch (error) {
    // A first run has no file yet: that is the default, not a diagnostic.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    // Silent save + silent load look identical to the user ("state reverts on
    // restart"), so the malformed-JSON path keeps one diagnostic line.
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`pi-webbox: invalid JSON at ${path}, using default ({}) — ${message}`);
    return {};
  }
}

/**
 * Writes a JSON object, creating parent directories.
 *
 * The bytes go to a sibling file that is renamed into place: a crash mid-write
 * leaves the previous config intact instead of a truncated one that would load
 * as `{}` and quietly drop every key. `mode` applies when the temp file is
 * created; `chmodSync` covers one left behind by an earlier failed write.
 *
 * @param path - The file to write.
 * @param data - The value to serialize.
 * @returns Whether the write succeeded.
 */
export function saveJsonFile(path: string, data: unknown): boolean {
  const temp = `${path}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf-8",
      mode: CONFIG_FILE_MODE,
    });
    chmodSync(temp, CONFIG_FILE_MODE);
    renameSync(temp, path);
    return true;
  } catch {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Nothing to clean up, or nothing allowed to: the save already failed.
    }
    return false;
  }
}
