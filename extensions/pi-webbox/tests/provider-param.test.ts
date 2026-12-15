/**
 * The `provider` parameter the tools share: when it exists at all, what
 * it offers, and what its description promises.
 */

import { describe, expect, it } from "vitest";

import type { VisibleProviderNames } from "#src/runtime/prepare.ts";
import { providerParameter } from "#src/tools/provider-param.ts";

const BOUND: VisibleProviderNames = {
  active: { name: "http", source: "default" },
  names: ["http"],
};

/**
 * The schema entry a tool's parameter object carries, if any.
 *
 * @param visible - The names a tool would offer.
 * @param tool - The tool the parameter belongs to.
 * @returns The `provider` property, or `undefined` when it is left out.
 */
function providerOf(
  visible: VisibleProviderNames,
  tool: "web_search" | "web_fetch" | "web_answer",
) {
  return providerParameter(visible, tool).provider as
    | { enum: string[]; description: string }
    | undefined;
}

describe("providerParameter", () => {
  it("leaves the parameter out when the bound provider is the only choice", () => {
    expect(providerOf(BOUND, "web_fetch")).toBeUndefined();
  });

  it("leaves it out when nothing at all can serve the capability", () => {
    expect(providerOf({ active: BOUND.active, names: [] }, "web_search")).toBeUndefined();
  });

  it("offers one literal per usable name, the bound one first", () => {
    const visible: VisibleProviderNames = {
      active: { name: "brave", source: "config" },
      names: ["brave", "searxng"],
    };
    expect(providerOf(visible, "web_search")?.enum).toEqual(["brave", "searxng"]);
  });

  it("says which provider an omitted parameter lands on, and its tier", () => {
    const visible: VisibleProviderNames = {
      active: { name: "grok", source: "config" },
      names: ["grok", "gemini"],
    };
    const description = providerOf(visible, "web_answer")?.description ?? "";
    expect(description).toContain("the call uses grok (config)");
    expect(description).toContain("One of: grok, gemini");
  });

  it("states the cost only where the default path is free", () => {
    const visible: VisibleProviderNames = {
      active: { name: "http", source: "default" },
      names: ["http", "jina"],
    };
    expect(providerOf(visible, "web_fetch")?.description).toContain("may bill the call");
    expect(providerOf(visible, "web_search")?.description).not.toContain("bill");
  });

  it("notes that the built-in search provider is keyless while others may need a key", () => {
    const visible: VisibleProviderNames = {
      active: { name: "duckduckgo", source: "default" },
      names: ["duckduckgo", "brave"],
    };
    const description = providerOf(visible, "web_search")?.description ?? "";
    expect(description).toContain(
      "The built-in `duckduckgo` provider is keyless and uses DuckDuckGo's HTML endpoint; other search providers may require an API key.",
    );
  });
});
