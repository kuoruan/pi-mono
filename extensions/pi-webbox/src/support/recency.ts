import type { SearchRecency } from "#src/catalog/types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENCY_DAYS: Record<SearchRecency, number> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365,
};

/** Inclusive UTC date bounds for a recency window. */
export interface RecencyDateWindow {
  /** Earliest date, formatted as YYYY-MM-DD. */
  start: string;
  /** Latest date, formatted as YYYY-MM-DD. */
  end: string;
}

/**
 * Resolves a recency window to UTC dates.
 *
 * @param recency - The requested recency window.
 * @param now - The current time in milliseconds since the epoch.
 * @returns Inclusive UTC date bounds.
 */
export function recencyDateWindow(recency: SearchRecency, now = Date.now()): RecencyDateWindow {
  const end = new Date(now).toISOString().slice(0, 10);
  const start = new Date(now - RECENCY_DAYS[recency] * DAY_MS).toISOString().slice(0, 10);
  return { start, end };
}

/**
 * Resolves the earliest UTC date for a recency window.
 *
 * @param recency - The requested recency window.
 * @param now - The current time in milliseconds since the epoch.
 * @returns The earliest date formatted as YYYY-MM-DD.
 */
export function recencyStartDate(recency: SearchRecency, now = Date.now()): string {
  return recencyDateWindow(recency, now).start;
}
