/**
 * The guidance overrides `config.json` may carry, and which of them reach the
 * prompt. The rules live in the schema; these cases pin what a violation costs.
 */

import { describe, expect, it } from "vitest";

import { readConfig } from "#src/config/config.ts";

import { writeConfig } from "./support/config.ts";

// The search slot's guidance as the real read path delivers it: written to a
// config file, salvaged by the schema, then read back.
function effective(stanza: unknown) {
  writeConfig({ guidance: { search: stanza } });
  return readConfig().guidance?.search ?? {};
}

/**
 * The same rules, through the real read path: a config file on disk, the
 * schema's per-field salvage, and then whatever decides which override the
 * tools actually use. The expectations are literals, not derived from the
 * implementation, so the matrix holds whichever layer enforces them.
 */
describe("guidance overrides read from a config file", () => {
  it("keeps a valid snippet", () => {
    expect(effective({ promptSnippet: "Search the web." })).toEqual({
      promptSnippet: "Search the web.",
    });
  });

  it("drops an empty snippet", () => {
    expect(effective({ promptSnippet: "" })).toEqual({});
  });

  it("keeps a whitespace-only snippet: the rule is non-empty, not trimmed", () => {
    expect(effective({ promptSnippet: "   " })).toEqual({ promptSnippet: "   " });
  });

  it("drops an empty guideline list", () => {
    expect(effective({ promptGuidelines: [] })).toEqual({});
  });

  it("keeps a valid guideline list", () => {
    expect(effective({ promptGuidelines: ["a", "b"] })).toEqual({
      promptGuidelines: ["a", "b"],
    });
  });

  it("drops the whole list when one entry is empty", () => {
    expect(effective({ promptGuidelines: ["a", ""] })).toEqual({});
  });

  it("drops the whole list when one entry is not a string", () => {
    expect(effective({ promptGuidelines: ["a", 7] })).toEqual({});
  });

  it("drops only the wrong-typed field beside a valid one", () => {
    expect(effective({ promptSnippet: 5, description: "kept" })).toEqual({
      description: "kept",
    });
  });

  it("reads a missing stanza as no overrides", () => {
    writeConfig({});
    expect(readConfig().guidance?.search).toBeUndefined();
  });

  it("drops a stanza of the wrong type", () => {
    expect(effective(42)).toEqual({});
    expect(effective("text")).toEqual({});
    expect(effective([{ promptSnippet: "x" }])).toEqual({});
  });

  it("keeps a whitespace-only list entry: entries are non-empty, not trimmed", () => {
    expect(effective({ promptGuidelines: ["a", "   "] })).toEqual({
      promptGuidelines: ["a", "   "],
    });
  });

  it("keeps the valid fields beside a dropped list", () => {
    expect(effective({ promptGuidelines: ["a", ""], description: "kept" })).toEqual({
      description: "kept",
    });
  });

  it("passes unknown sibling keys through, out of reach of the prompt surface", () => {
    // The config file is the user's: keys this extension does not understand are
    // preserved verbatim. The prompt reads three named fields and nothing else,
    // so they cannot reach it.
    writeConfig({ guidance: { search: { promptSnippet: "kept", extra: 1 } } });
    const stanza = readConfig().guidance?.search;
    expect(stanza).toEqual({ promptSnippet: "kept", extra: 1 });
    expect(Object.keys(stanza ?? {})).toContain("promptSnippet");

    // `/webbox` saves what it read: a second cycle must not drop the key either.
    writeConfig(readConfig());
    expect(readConfig().guidance?.search).toEqual({ promptSnippet: "kept", extra: 1 });
  });
});
