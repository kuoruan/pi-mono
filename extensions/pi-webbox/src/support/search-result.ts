/**
 * The rule every search adapter shares: a vendor row becomes a `SearchResult`
 * whose three fields are always strings.
 *
 * Only that rule lives here. Which vendor field feeds which one, what to drop,
 * how many to keep — those stay in the adapter that knows its wire format.
 */

import type { SearchResult } from "#src/catalog/types.ts";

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
