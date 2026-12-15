/**
 * What the vendor-backed adapters share, and nothing about any one vendor: the
 * API key, the request function they are wired with (carrying the configured
 * `api` headers and the `api` proxy setting), and the rule that turns a
 * vendor's rows into `SearchResult`s.
 *
 * A vendor's wire format, its auth header and its failure hints stay in its
 * adapter file.
 */
import type { SearchResult } from "#src/catalog/types.ts";
import type { VendorRequest } from "#src/support/http.ts";
import { createVendorRequest } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";
import { normalizedBaseUrl } from "#src/support/url.ts";

/** What every adapter is constructed with: the key, the headers, the proxy. */
export interface VendorProviderOptions {
  /** The API key the vendor's API authenticates with; absent when the provider declares none. */
  apiKey?: string;
  /** The `api` headers configured for this provider. */
  headers?: Readonly<Record<string, string>>;
  /** The `api` proxy setting this call runs with; absent means `direct`. */
  proxy?: ProxySetting;
}

/** An adapter that also talks to a configured endpoint. */
export interface BaseUrlProviderOptions extends VendorProviderOptions {
  /**
   * The endpoint this call uses. Optional for the same reason `apiKey` is: the
   * declaration marks it required and readiness refuses the call before the
   * adapter is built, so the wiring carries what resolved, not what is missing.
   */
  baseUrl?: string;
}

export abstract class VendorBackedProvider {
  /** The API key the vendor's API authenticates with; empty when the provider declares none. */
  protected readonly apiKey: string;

  /** The call to make instead of `fetch`. */
  protected readonly request: VendorRequest;

  constructor(options: VendorProviderOptions) {
    this.apiKey = options.apiKey?.trim() ?? "";
    this.request = createVendorRequest(options.headers, options.proxy);
  }
}

/** Adds the normalized endpoint a base-URL adapter builds its paths from. */
export abstract class BaseUrlProvider extends VendorBackedProvider {
  protected readonly baseUrl: string;

  constructor(options: BaseUrlProviderOptions) {
    super(options);
    this.baseUrl = normalizedBaseUrl(options.baseUrl);
  }
}

/** The fields a vendor row can offer, before missing or null ones become empty strings. */
export interface SearchRow {
  title?: string | null;
  url?: string | null;
  snippet?: string | null;
}

/**
 * Reads one list field of a vendor's JSON as rows.
 *
 * Vendor JSON is unchecked: a body that is not the documented shape, or an array
 * holding `null`, must not throw a `TypeError` that names neither the provider
 * nor the field. Missing rows read as no rows, which every reader already
 * reports.
 *
 * @param value - The field as the vendor sent it.
 * @returns The entries when the field is an array, an empty list otherwise.
 */
export function asRows<T>(value: readonly (T | null)[] | null | undefined): readonly (T | null)[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Maps vendor rows to search results, filling what the vendor omitted.
 *
 * @param rows - The rows the vendor returned.
 * @param pick - Reads the fields off one row, in vendor vocabulary.
 * @returns One result per row, in order.
 */
export function toSearchResults<T>(
  rows: readonly T[],
  pick: (row: T) => SearchRow,
): SearchResult[] {
  return rows.map((row) => {
    const { title, url, snippet } = pick(row);
    return { title: title ?? "", url: url ?? "", snippet: snippet ?? "" };
  });
}
