/**
 * What a vendor-backed adapter shares with the others, and nothing about any
 * one vendor: the API key and request function it is wired with — carrying the
 * configured `api` headers and the `api` proxy setting — and the rule that
 * turns a vendor's rows into `SearchResult`s.
 *
 * A vendor's own wire format, its auth header and its failure hints stay in its
 * adapter file.
 */
import type { SearchResult } from "#src/catalog/types.ts";
import type { VendorRequest } from "#src/support/http.ts";
import { createVendorRequest } from "#src/support/http.ts";
import type { ProxySetting } from "#src/support/proxy.ts";

export abstract class VendorBackedProvider {
  /** The key the vendor authenticates; empty when the provider declared none. */
  protected readonly apiKey: string;

  /** The call to make instead of `fetch`. */
  protected readonly request: VendorRequest;

  constructor(apiKey: string, headers?: Readonly<Record<string, string>>, proxy?: ProxySetting) {
    this.apiKey = apiKey;
    this.request = createVendorRequest(headers, proxy);
  }
}

/** The fields a vendor row can offer, before missing or null ones become empty strings. */
export interface SearchRow {
  title?: string | null;
  url?: string | null;
  snippet?: string | null;
}

/**
 * Maps vendor rows to search results, filling what the vendor omitted.
 *
 * @param rows - The rows the vendor returned.
 * @param pick - Reads the three fields off one row, in vendor vocabulary.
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
