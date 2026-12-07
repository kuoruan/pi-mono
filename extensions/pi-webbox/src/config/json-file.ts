/**
 * The one JSON-file reader/writer for this extension's config.
 *
 * A missing, malformed or non-object file reads as `{}`; a save returns `false`
 * on any filesystem failure, because every caller shows a "Saved …" notice and
 * must not lie on a full disk or a read-only mount. Plain JSON, not JSONC: the
 * file is written by `/webbox` and read back by one schema.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Config files hold API keys: owner read/write only. */
const CONFIG_FILE_MODE = 0o600;

/**
 * Reads a JSON file as an object.
 *
 * @param path - The file to read.
 * @returns The parsed object, or `{}` when the file is missing, unreadable or
 *   does not hold an object.
 */
export function loadJsonFile<T>(path: string): T {
  if (!existsSync(path)) return {} as T;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {} as T;
    return parsed as T;
  } catch (error) {
    // Silent save + silent load look identical to the user ("state reverts on
    // restart"), so the malformed-JSON path keeps one diagnostic line.
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`pi-webbox: invalid JSON at ${path}, using default ({}) — ${message}`);
    return {} as T;
  }
}

/**
 * Writes a JSON object, creating parent directories. `mode` applies at create
 * time; `chmodSync` covers a file that already existed with wider permissions,
 * so a rename-based atomic write is not needed to keep the file private.
 *
 * @param path - The file to write.
 * @param data - The value to serialise.
 * @returns Whether the write succeeded.
 */
export function saveJsonFile(path: string, data: unknown): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf-8",
      mode: CONFIG_FILE_MODE,
    });
    chmodSync(path, CONFIG_FILE_MODE);
    return true;
  } catch {
    return false;
  }
}
