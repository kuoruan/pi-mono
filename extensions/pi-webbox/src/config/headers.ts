/**
 * The custom request headers configured for one provider: what is usable, and
 * what was dropped.
 *
 * A header is validated here, where the config value enters — a name the wire
 * can carry, a value without CR/LF, and no attempt to own a transport header.
 * An entry that fails is dropped rather than disabling the provider: one typo
 * must not cost the user their whole setup, and the count is reported so it is
 * not silent either. Values never appear in a message.
 */

import type { ProviderHeaders } from "#src/catalog/types.ts";
import { WILDCARD_ORIGIN } from "#src/constants.ts";
import { isValidHeader } from "#src/support/headers.ts";
import { isHttpScheme, parseUrl } from "#src/support/url.ts";
import { ownValue } from "#src/support/values.ts";

import type { WebToolsConfig } from "./schema.ts";

/** A provider's headers, plus how many configured entries were unusable. */
export interface ResolvedProviderHeaders {
  headers: ProviderHeaders;
  /** Entries dropped by validation, counted for `/webbox status`. */
  invalid: number;
}

/** One header map, split into what may be sent and how much was dropped. */
interface HeaderEntries {
  kept: Array<[string, string]>;
  invalid: number;
}

/**
 * Turns a config's `headers.<provider>` into the `api` and `target` maps a
 * provider uses.
 *
 * @param config - The parsed config.
 * @param providerName - The provider whose entry to read.
 * @returns The usable headers, and the number of entries dropped.
 */
export function resolveProviderHeaders(
  config: WebToolsConfig,
  providerName: string,
): ResolvedProviderHeaders {
  const declared = ownValue(config.headers, providerName);

  const api = splitEntries(declared?.api);
  const target: Record<string, Record<string, string>> = {};
  let invalid = api.invalid;

  for (const [key, values] of Object.entries(declared?.target ?? {})) {
    // The key is stored in the form a hop's own origin takes, so `https://ex.com/`
    // and `https://ex.com:443` reach the same entry a request reports.
    const origin = key === WILDCARD_ORIGIN ? WILDCARD_ORIGIN : originKeyOf(key);
    if (!origin) {
      invalid++;
      continue;
    }
    const entries = splitEntries(values);
    invalid += entries.invalid;
    // Spellings of one origin are one entry: keep every set of headers.
    if (entries.kept.length > 0)
      target[origin] = { ...target[origin], ...Object.fromEntries(entries.kept) };
  }

  return { headers: { api: Object.fromEntries(api.kept), target }, invalid };
}

/**
 * Whether anything usable was configured, so a caller can leave the field off
 * instead of handing out empty maps.
 *
 * @param headers - The provider's resolved headers.
 * @returns Whether either map has an entry.
 */
export function hasConfiguredHeaders(headers: ProviderHeaders): boolean {
  return Object.keys(headers.api).length > 0 || Object.keys(headers.target).length > 0;
}

/**
 * The entries that pass validation. A name differing only by case is a
 * duplicate: the first spelling is sent and the next one counts as dropped.
 *
 * @param values - One configured header map.
 * @returns The usable entries and how many were dropped.
 */
function splitEntries(values: Readonly<Record<string, string>> | undefined): HeaderEntries {
  const seen = new Set<string>();
  const kept: Array<[string, string]> = [];
  let invalid = 0;
  for (const [name, value] of Object.entries(values ?? {})) {
    const key = name.toLowerCase();
    if (!isValidHeader(name, value) || seen.has(key)) {
      invalid++;
      continue;
    }
    seen.add(key);
    kept.push([name, value]);
  }
  return { kept, invalid };
}

/**
 * The origin a config key denotes, or `undefined` when it denotes none.
 *
 * A key is a site, not one of its pages, and never carries a password: a path,
 * a query, a fragment or credentials mean the key was meant as something else,
 * and silently widening it to the whole origin would send a header somewhere
 * the user did not authorize.
 *
 * @param key - The config key.
 * @returns The origin it denotes, when it is one.
 */
function originKeyOf(key: string): string | undefined {
  const url = parseUrl(key);
  if (!url) return undefined;
  if (!isHttpScheme(url.protocol)) return undefined;
  if (url.username || url.password) return undefined;
  if (url.pathname !== "/" || url.search || url.hash) return undefined;
  return url.origin;
}
