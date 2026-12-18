/**
 * Per-field repair of a config that failed the whole-schema check.
 *
 * The schema says what a valid config is (`schema.ts`); this module decides what
 * to keep of one that is not. It reads the errors typebox reports, deletes only
 * the paths they name, and gives up when it cannot make progress — so one
 * wrong-typed leaf costs that field alone, and an unsalvageable file costs
 * everything.
 */

import { Value } from "typebox/value";

import { isNullOrUndef, isRecord } from "#src/support/values.ts";

import { type WebToolsConfig, WebToolsConfigSchema } from "./schema.ts";

/**
 * Splits a `Value.Errors` `instancePath` into the keys it names.
 *
 * Typebox joins the keys with `/` and does **not** escape a `/` inside a key, so
 * a provider name like `a/b` arrives as two segments. The split is therefore the
 * most this can recover; `deleteAtPath` puts the remainder back together when the
 * next single segment is not there. A key that collides with a real one (`a` next
 * to `a/b`) stays unsalvageable, because the path cannot say which it meant.
 *
 * @param instancePath - The reported path (`""` for the root).
 * @returns The keys named, in order.
 */
function errorPathKeys(instancePath: string): string[] {
  return instancePath === "" ? [] : instancePath.slice(1).split("/");
}

/**
 * Deletes the value the keys name, and nothing more.
 *
 * Some shapes need care. A path that descends into an array widens to the array's
 * field, because deleting one element leaves a sparse hole that still fails
 * validation. And a key containing `/` arrives split (Typebox does not escape
 * it), so when the next single segment is absent the rest of the path is tried
 * as one key. Anything else is no progress, which is how a pass detects that it
 * cannot repair the file.
 *
 * @param root - The config to mutate.
 * @param keys - The keys the reported path named.
 * @returns Whether something was deleted.
 */
function deleteAtPath(root: Record<string, unknown>, keys: string[]): boolean {
  const [first, ...rest] = keys;
  if (first === undefined) return false;
  let owner: Record<string, unknown> = root;
  let key = first;
  for (const [index, childKey] of rest.entries()) {
    const next = owner[key];
    if (isNullOrUndef(next) || typeof next !== "object") return false;
    if (Array.isArray(next)) {
      delete owner[key];
      return true;
    }
    if (!isRecord(next)) return false;
    if (Object.hasOwn(next, childKey)) {
      owner = next;
      key = childKey;
      continue;
    }
    const joined = rest.slice(index).join("/");
    if (joined !== childKey && Object.hasOwn(next, joined)) {
      delete next[joined];
      return true;
    }
    return false;
  }
  if (!Object.hasOwn(owner, key)) return false;
  delete owner[key];
  return true;
}

/**
 * Deletes only the paths `Value.Errors` names, so one wrong-typed leaf costs
 * that field alone. Deletions are schema-driven and unknown keys report no
 * errors, so the pass-through contract holds. A round that deletes nothing, or a
 * config still failing after the bounded passes, degrades to `{}`.
 *
 * @param raw - The object read from disk.
 * @returns The salvaged config, or `undefined` when it cannot be salvaged.
 */
export const salvageConfig = (raw: object): WebToolsConfig | undefined => {
  if (!isRecord(raw)) return undefined;
  const cfg = structuredClone(raw);
  for (let pass = 0; pass < 5; pass++) {
    const errors = [...Value.Errors(WebToolsConfigSchema, cfg)];
    if (errors.length === 0) return Value.Check(WebToolsConfigSchema, cfg) ? cfg : undefined;
    let deleted = false;
    for (const e of errors) {
      const keys = errorPathKeys(e.instancePath);
      if (keys.length === 0) return undefined; // root itself invalid — unsalvageable
      if (deleteAtPath(cfg, keys)) deleted = true;
    }
    if (!deleted) return undefined;
  }
  return Value.Check(WebToolsConfigSchema, cfg) ? cfg : undefined;
};
