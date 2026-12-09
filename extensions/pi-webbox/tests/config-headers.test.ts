/**
 * Custom request headers: what survives validation, and what one origin
 * receives.
 *
 * These are pure functions over a config object, so the rules are pinned here:
 * a name the wire can carry, a value without CR/LF, no transport header, and a
 * target key that is an origin or `"*"`.
 */

import { describe, expect, it } from "vitest";

import { hasConfiguredHeaders, resolveProviderHeaders } from "#src/config/headers.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import { targetHeadersFor } from "#src/support/headers.ts";

/**
 * Resolves the `p` provider's entry.
 *
 * @param entry - That provider's declared headers.
 * @returns The resolved headers and the dropped count.
 */
function resolveFor(entry: unknown) {
  const config = { headers: { p: entry } } as WebToolsConfig;
  return resolveProviderHeaders(config, "p");
}

describe("resolveProviderHeaders", () => {
  it("keeps usable api headers", () => {
    const { headers, invalid } = resolveFor({ api: { "X-Integration": "acme" } });

    expect(headers.api).toEqual({ "X-Integration": "acme" });
    expect(invalid).toBe(0);
  });

  it("drops a transport header, an invalid name, and a value with CR/LF", () => {
    const { headers, invalid } = resolveFor({
      api: {
        Host: "elsewhere.test",
        "bad name": "x",
        "X-Injected": "a\r\nX-Evil: b",
        "X-Fine": "ok",
      },
    });

    expect(headers.api).toEqual({ "X-Fine": "ok" });
    expect(invalid).toBe(3);
  });

  it("leaves both maps empty when every configured header is dropped", () => {
    const { headers, invalid } = resolveFor({ api: { Host: "elsewhere.test", "bad name": "x" } });

    expect(headers).toEqual({ api: {}, target: {} });
    expect(invalid).toBe(2);
    expect(hasConfiguredHeaders(headers)).toBe(false);
  });

  it("keeps the first spelling of a name that appears twice in different case", () => {
    const { headers, invalid } = resolveFor({ api: { "X-Token": "first", "x-token": "second" } });

    expect(headers.api).toEqual({ "X-Token": "first" });
    expect(invalid).toBe(1);
  });

  it("accepts the wildcard and an exact origin, and drops anything else", () => {
    const { headers, invalid } = resolveFor({
      target: {
        "*": { "X-All": "1" },
        "https://ex.com": { "X-Exact": "2" },
        "https://ex.com/path": { "X-Path": "3" },
        "https://ex.com/?q=1": { "X-Query": "4" },
        "ftp://ex.com": { "X-Scheme": "5" },
        "https://user:pw@ex.com": { "X-Creds": "6" },
      },
    });

    expect(Object.keys(headers.target).toSorted()).toEqual(["*", "https://ex.com"]);
    expect(invalid).toBe(4);
  });

  it("stores an origin key in the form a request reports, merging its spellings", () => {
    const { headers, invalid } = resolveFor({
      target: {
        "https://ex.com/": { "X-Slash": "1" },
        "https://ex.com:443": { "X-Port": "2" },
        "HTTPS://EX.COM": { "X-Case": "3" },
      },
    });

    expect(headers.target).toEqual({
      "https://ex.com": { "X-Slash": "1", "X-Port": "2", "X-Case": "3" },
    });
    expect(invalid).toBe(0);
  });

  it("leaves both maps empty when nothing is declared for the provider", () => {
    const { headers, invalid } = resolveFor(undefined);

    expect(headers).toEqual({ api: {}, target: {} });
    expect(invalid).toBe(0);
    expect(hasConfiguredHeaders(headers)).toBe(false);
  });
});

describe("targetHeadersFor", () => {
  const headers = {
    api: {},
    target: {
      "*": { "X-All": "wildcard", "X-Both": "wildcard" },
      "https://ex.com": { "X-Both": "exact" },
    },
  };

  it("applies the wildcard entry to any origin", () => {
    expect(targetHeadersFor(headers, "https://other.test")).toEqual({
      "X-All": "wildcard",
      "X-Both": "wildcard",
    });
  });

  it("lets the origin's own entry override the wildcard", () => {
    expect(targetHeadersFor(headers, "https://ex.com")).toEqual({
      "X-All": "wildcard",
      "X-Both": "exact",
    });
  });

  it("returns nothing for a provider with no headers", () => {
    expect(targetHeadersFor(undefined, "https://ex.com")).toEqual({});
  });
});
