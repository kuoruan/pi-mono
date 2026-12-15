/**
 * Parses human-readable byte sizes for config values.
 *
 * The accepted spellings follow the `bytes` and `humanbytes` packages:
 * optional whitespace around the number and unit, case-insensitive units, and
 * binary multiples for `KB`/`MB`/`GB` (1024-based). IEC names such as `KiB`,
 * `MiB` and `GiB` are always 1024-based.
 */

/** JSON Schema pattern matching the spellings `parseByteSize` accepts. */
export const BYTE_SIZE_JSON_PATTERN =
  "^\\s*\\d+(?:\\.\\d+)?\\s*(?:[bB](?:[yY][tT][eE][sS])?|[kKmMgGtTpP](?:[iI]?[bB])?)?\\s*$";

/** JSON Schema pattern matching spellings that carry an explicit unit. */
export const BYTE_SIZE_WITH_UNIT_JSON_PATTERN =
  "^\\s*\\d+(?:\\.\\d+)?\\s*(?:[bB](?:[yY][tT][eE][sS])?|[kKmMgGtTpP](?:[iI]?[bB]))\\s*$";

const BYTE_SIZE_PATTERN = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]*)\s*$/;
const BYTE_SIZE_WITH_UNIT_PATTERN = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$/;

const UNIT_MULTIPLIERS: Readonly<Record<string, number>> = {
  "": 1,
  b: 1,
  byte: 1,
  bytes: 1,
  k: 1024,
  kb: 1024,
  kib: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  t: 1024 ** 4,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
  p: 1024 ** 5,
  pb: 1024 ** 5,
  pib: 1024 ** 5,
};

/**
 * Parses a byte size string such as `"10MB"`, `"1.5 MiB"` or `"1024"`.
 *
 * @param value - The size string to parse.
 * @returns Whole bytes, or undefined when the string is invalid or not positive.
 */
export function parseByteSize(value: string): number | undefined {
  const match = BYTE_SIZE_PATTERN.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = UNIT_MULTIPLIERS[unit];
  if (!Number.isFinite(amount) || multiplier === undefined) return undefined;
  const bytes = Math.floor(amount * multiplier);
  return Number.isSafeInteger(bytes) && bytes >= 1 ? bytes : undefined;
}

/**
 * Parses a byte size string that must carry an explicit unit, rejecting bare
 * numbers such as `"350"` that would otherwise silently mean bytes.
 *
 * @param value - The size string to parse.
 * @returns Whole bytes, or undefined when the string is invalid or unitless.
 */
export function parseByteSizeWithUnit(value: string): number | undefined {
  const match = BYTE_SIZE_WITH_UNIT_PATTERN.exec(value);
  if (!match) return undefined;
  const unit = match[2].toLowerCase();
  const multiplier = UNIT_MULTIPLIERS[unit];
  if (multiplier === undefined) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return undefined;
  const bytes = Math.floor(amount * multiplier);
  return Number.isSafeInteger(bytes) && bytes >= 1 ? bytes : undefined;
}

/**
 * Formats whole bytes as a compact binary-unit string such as `100MB`.
 *
 * @param bytes - Whole bytes.
 * @returns The human-readable size.
 */
export function formatByteSize(bytes: number): string {
  const units: readonly (readonly [string, number])[] = [
    ["TB", 1024 ** 4],
    ["GB", 1024 ** 3],
    ["MB", 1024 ** 2],
    ["KB", 1024],
    ["B", 1],
  ];
  for (const [unit, size] of units) {
    if (bytes >= size) {
      const amount = bytes / size;
      const text = Number.isInteger(amount) ? String(amount) : String(Number(amount.toFixed(1)));
      return `${text}${unit}`;
    }
  }
  return `${bytes}B`;
}

/**
 * Normalizes a configured byte limit, falling back to the supplied default for
 * anything that is not a positive finite byte count.
 *
 * @param value - A number of bytes or a human-readable size string.
 * @param fallback - The default limit.
 * @returns Whole bytes, or the fallback.
 */
export function resolveByteSize(value: unknown, fallback: number): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  }
  if (typeof value === "string") return parseByteSize(value) ?? fallback;
  return fallback;
}
