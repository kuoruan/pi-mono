import { describe, expect, it } from "vitest";

import { recencyDateWindow, recencyStartDate } from "#src/support/recency.ts";

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

describe("recency date windows", () => {
  it("resolves each recency window to inclusive UTC dates", () => {
    expect(recencyDateWindow("day", NOW)).toEqual({ start: "2026-01-14", end: "2026-01-15" });
    expect(recencyDateWindow("week", NOW)).toEqual({ start: "2026-01-08", end: "2026-01-15" });
    expect(recencyDateWindow("month", NOW)).toEqual({ start: "2025-12-16", end: "2026-01-15" });
    expect(recencyDateWindow("year", NOW)).toEqual({ start: "2025-01-15", end: "2026-01-15" });
  });

  it("returns the earliest date string", () => {
    expect(recencyStartDate("week", NOW)).toBe("2026-01-08");
  });
});
