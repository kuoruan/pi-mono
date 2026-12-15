/**
 * Values the user supplies from outside the code: an environment variable, an
 * entry in the config file. Each is read with the same suspicion — a blank
 * value is not set, and a map is read only through its own keys, so a provider
 * may be named `constructor` without picking up something inherited from
 * `Object.prototype`.
 */

/**
 * Whether a value is null or undefined.
 *
 * @param value - The value to inspect.
 * @returns Whether it is null or undefined.
 */
export function isNullOrUndef(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

/**
 * Whether the value is a non-null, non-array object.
 *
 * @param value - The value to inspect.
 * @returns Whether it is a record.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A value the environment supplied, and the variable that held it. */
export interface EnvValue {
  value: string;
  envVar: string;
}

/**
 * Reads one variable in either the upper-case or lower-case form.
 *
 * @param name - The upper-case variable name.
 * @param env - Environment view to read; defaults to `process.env`.
 * @returns The trimmed value, or `undefined` when unset or blank.
 */
export function readEnvVar(
  name: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const raw = env[name] ?? env[name.toLowerCase()];
  return nonBlank(raw);
}

/**
 * The first variable that is set, in the order given. The names are read as
 * declared: this is not the proxy variables' either-case rule.
 *
 * @param names - The variables to read, in declaration order.
 * @param env - Environment view to read; defaults to `process.env`.
 * @returns The value and the variable that held it, if one is set.
 */
export function firstEnvVar(
  names: readonly string[] | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): EnvValue | undefined {
  for (const name of names ?? []) {
    const value = nonBlank(env[name]);
    if (value !== undefined) return { value, envVar: name };
  }
  return undefined;
}

/**
 * Reads one entry of a map the user wrote — `apiKeys`, `baseUrls`, `headers`,
 * `provider` — if the map owns that key.
 *
 * @param map - The map as the config file holds it, if present.
 * @param name - The key to read.
 * @returns The value, or `undefined` when the map does not have that own key.
 */
export function ownValue<T>(map: Record<string, T> | undefined, name: string): T | undefined {
  if (isNullOrUndef(map) || !Object.hasOwn(map, name)) return undefined;
  return map[name];
}

/**
 * What "set" means: present, and not blank once trimmed.
 *
 * @param raw - The value as the environment holds it.
 * @returns The trimmed value, or `undefined` when it is not set.
 */
function nonBlank(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}
