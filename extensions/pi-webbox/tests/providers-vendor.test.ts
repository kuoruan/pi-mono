/**
 * The one rule every search adapter shares: a vendor row becomes a result whose
 * fields are strings. The interesting cases are what a vendor omits or
 * nulls — each becomes an empty string, never `undefined` or the literal
 * `"null"`.
 */

import { describe, expect, it } from "vitest";

import { toSearchResults } from "#src/providers/vendor.ts";

describe("toSearchResults", () => {
  it("reads the fields a vendor offers, in vendor vocabulary", () => {
    const rows = [{ name: "One", link: "https://one.test", blurb: "first" }];

    expect(
      toSearchResults(rows, (row) => ({ title: row.name, url: row.link, snippet: row.blurb })),
    ).toEqual([{ title: "One", url: "https://one.test", snippet: "first" }]);
  });

  it("fills each omitted or null field with an empty string, keeping an empty one as given", () => {
    const rows = [{ title: "T" }, { title: null, url: null, snippet: null }, { snippet: "" }];

    expect(toSearchResults(rows, (row) => row)).toEqual([
      { title: "T", url: "", snippet: "" },
      { title: "", url: "", snippet: "" },
      { title: "", url: "", snippet: "" },
    ]);
  });

  it("keeps one result per row, in order", () => {
    const rows = ["b", "a"];

    expect(toSearchResults(rows, (row) => ({ title: row }))).toEqual([
      { title: "b", url: "", snippet: "" },
      { title: "a", url: "", snippet: "" },
    ]);
  });

  it("returns an empty list for an empty list", () => {
    expect(toSearchResults([], (row: { title?: string }) => row)).toEqual([]);
  });

  it("treats null and undefined rows as no results", () => {
    expect(toSearchResults(null, (row: { title?: string }) => row)).toEqual([]);
    expect(toSearchResults(undefined, (row: { title?: string }) => row)).toEqual([]);
  });

  it("treats non-array rows and null entries as no results", () => {
    expect(
      toSearchResults(
        [null, { title: "T" }, undefined] as unknown as Array<{ title?: string }>,
        (row) => row,
      ),
    ).toEqual([{ title: "T", url: "", snippet: "" }]);
    expect(toSearchResults({} as unknown as Array<{ title?: string }>, (row) => row)).toEqual([]);
  });
});
