/**
 * Parses human-readable durations for config values.
 *
 * Units are explicit and case-insensitive: `ms`, `s`, `m`, `h` and `d`
 * (milliseconds, seconds, minutes, hours and days). Fractions are allowed and
 * resolved to whole milliseconds.
 */

/** JSON Schema pattern matching the spellings `parseDuration` accepts. */
export const DURATION_JSON_PATTERN = "^\\s*\\d+(?:\\.\\d+)?\\s*(?:[mM][sS]|[sSmMhHdD])\\s*$";

const DURATION_PATTERN = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$/;

const UNIT_MULTIPLIERS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * Parses a duration string such as `"30m"`, `"1.5h"` or `"500ms"`.
 *
 * @param value - The duration string to parse.
 * @returns Whole milliseconds, or undefined when the string is invalid or not positive.
 */
export function parseDuration(value: string): number | undefined {
  const match = DURATION_PATTERN.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const multiplier = UNIT_MULTIPLIERS[match[2].toLowerCase()];
  if (!Number.isFinite(amount) || multiplier === undefined) return undefined;
  const ms = Math.floor(amount * multiplier);
  return Number.isSafeInteger(ms) && ms >= 1 ? ms : undefined;
}

/**
 * Formats whole milliseconds as a compact duration string such as `30s`.
 *
 * @param ms - Whole milliseconds.
 * @returns The human-readable duration.
 */
export function formatDuration(ms: number): string {
  const units: readonly (readonly [string, number])[] = [
    ["d", 24 * 60 * 60 * 1000],
    ["h", 60 * 60 * 1000],
    ["m", 60 * 1000],
    ["s", 1000],
    ["ms", 1],
  ];
  for (const [unit, size] of units) {
    if (ms >= size && ms % size === 0) return `${ms / size}${unit}`;
  }
  return `${ms}ms`;
}

/**
 * Normalizes a configured duration, falling back to the supplied default for
 * anything that is not a positive finite duration.
 *
 * @param value - A number in the caller's numeric unit or a human-readable duration string.
 * @param numericUnitMs - How many milliseconds one numeric unit represents.
 * @param fallbackMs - The default duration in milliseconds.
 * @returns Whole milliseconds, or the fallback.
 */
export function resolveDurationMs(
  value: unknown,
  numericUnitMs: number,
  fallbackMs: number,
): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 1) return fallbackMs;
    const ms = Math.floor(value * numericUnitMs);
    return Number.isSafeInteger(ms) && ms >= 1 ? ms : fallbackMs;
  }
  if (typeof value === "string") return parseDuration(value) ?? fallbackMs;
  return fallbackMs;
}
