/**
 * Request headers: the validation a configured header passes, and the merge
 * that puts it over a client's own defaults.
 *
 * Validation happens where configured values enter, so an unusable header is
 * dropped before any request is built rather than failing at the socket. The
 * merge is case-insensitive because header names are: a configured
 * `authorization` replaces the adapter's `Authorization` instead of sending two.
 */

import type { ProviderHeaders } from "#src/catalog/types.ts";

/**
 * Names the transport owns. A configured value here would not be "an extra
 * header" — it would rewrite how the request itself is framed or addressed, so
 * these are refused rather than merged.
 */
const RESERVED_HEADER_NAMES: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
]);

/** An RFC 9110 field-name: one or more tchar, no separators, no whitespace. */
const HEADER_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/**
 * Latin-1: what a header value can be, since one is serialized as a ByteString.
 * Tab is allowed, CR/LF/NUL and anything above U+00FF are not.
 */
const HEADER_VALUE_REGEX = /^[\t\x20-\x7e\x80-\xff]+$/;

/**
 * Whether a configured header can be sent as-is.
 *
 * @param name - The header name from the config file.
 * @param value - The header value from the config file.
 * @returns Whether both are usable.
 */
export function isValidHeader(name: string, value: string): boolean {
  if (!HEADER_NAME_REGEX.test(name)) return false;
  if (RESERVED_HEADER_NAMES.has(name.toLowerCase())) return false;
  if (!HEADER_VALUE_REGEX.test(value)) return false;
  return value.trim() !== "";
}

/**
 * Puts `custom` over `base`, matching names case-insensitively.
 *
 * A custom entry replaces the base entry of the same name (the custom spelling
 * wins) and never appends a second value, so one header name can never reach
 * the wire twice.
 *
 * @param base - The headers the client builds for itself.
 * @param custom - The configured headers.
 * @returns A new header map.
 */
export function mergeHeaders(
  base: Readonly<Record<string, string>>,
  custom: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const merged = new Map<string, { name: string; value: string }>();
  for (const [name, value] of Object.entries(base)) {
    merged.set(name.toLowerCase(), { name, value });
  }
  for (const [name, value] of Object.entries(custom ?? {})) {
    merged.set(name.toLowerCase(), { name, value });
  }
  return Object.fromEntries([...merged.values()].map(({ name, value }) => [name, value]));
}

/** The wildcard target: headers under it apply to every origin. */
export const WILDCARD_ORIGIN = "*";

/**
 * The headers one origin receives: the wildcard entry, then that origin's own
 * entry over it.
 *
 * @param headers - The provider's resolved headers.
 * @param origin - The origin of the request about to be made.
 * @returns The headers to add, possibly empty.
 */
export function targetHeadersFor(
  headers: ProviderHeaders | undefined,
  origin: string,
): Readonly<Record<string, string>> {
  return mergeHeaders(headers?.target[WILDCARD_ORIGIN] ?? {}, headers?.target[origin] ?? {});
}

/**
 * Binds a provider's resolved headers to a page fetcher's per-hop lookup.
 *
 * @param headers - The provider's resolved headers.
 * @returns The lookup the page fetcher calls with each hop's origin.
 */
export function headersForOrigin(
  headers: ProviderHeaders | undefined,
): (origin: string) => Readonly<Record<string, string>> {
  return (origin) => targetHeadersFor(headers, origin);
}

/**
 * The origin of a URL, or `undefined` when it is not one yet.
 *
 * @param value - A URL as written, not yet validated.
 * @returns Its origin, when `URL` can parse it.
 */
export function originOfUrl(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}
