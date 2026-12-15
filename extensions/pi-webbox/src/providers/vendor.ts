/**
 * What the vendor-backed adapters share, and nothing about any one vendor: the
 * API key, the request function they are wired with (carrying the configured
 * `api` headers and the `api` proxy setting), and the rule that turns a
 * vendor's rows into `SearchResult`s.
 *
 * A vendor's wire format, its auth header and its failure hints stay in its
 * adapter file.
 */
import type { ProviderCallContext, SearchResult } from "#src/catalog/types.ts";
import type { VendorRequest } from "#src/support/http.ts";
import { createVendorRequest } from "#src/support/http.ts";
import { normalizedBaseUrl } from "#src/support/url.ts";
import { isNullOrUndef } from "#src/support/values.ts";

/**
 * The API key a provider call resolves to, trimmed; empty when absent.
 *
 * @param context - The provider call context.
 * @returns The trimmed API key.
 */
export function providerApiKey(context: ProviderCallContext): string {
  return context.creds.apiKey?.trim() ?? "";
}

/**
 * The request function for one provider call, carrying `api` headers and proxy.
 *
 * @param context - The provider call context.
 * @returns The vendor request helper.
 */
export function providerRequest(context: ProviderCallContext): VendorRequest {
  return createVendorRequest(context.creds.headers?.api, context.runtime.proxy);
}

/**
 * The normalized base URL for one base-URL provider call.
 *
 * @param context - The provider call context.
 * @returns The normalized base URL.
 */
export function providerBaseUrl(context: ProviderCallContext): string {
  return normalizedBaseUrl(context.creds.baseUrl);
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
  rows: readonly T[] | null | undefined,
  pick: (row: T) => SearchRow,
): SearchResult[] {
  const results: SearchResult[] = [];
  if (!Array.isArray(rows)) return results;
  for (const row of rows) {
    if (isNullOrUndef(row)) continue;
    const { title, url, snippet } = pick(row);
    results.push({ title: title ?? "", url: url ?? "", snippet: snippet ?? "" });
  }
  return results;
}
