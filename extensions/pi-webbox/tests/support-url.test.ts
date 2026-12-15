import { describe, expect, it } from "vitest";

import {
  hostOf,
  isHostWithinDomain,
  normalizedBaseUrl,
  parseUrl,
  resolveHttpUrl,
} from "#src/support/url.ts";

describe("parseUrl", () => {
  it("returns the URL it can parse", () => {
    expect(parseUrl("https://example.com/a?b=1")?.href).toBe("https://example.com/a?b=1");
  });

  it("returns undefined instead of throwing on what it cannot parse", () => {
    expect(parseUrl("not a url")).toBeUndefined();
  });
});

describe("hostOf", () => {
  it("keeps the port as written", () => {
    expect(hostOf("https://api.example.com:8443/x")).toBe("api.example.com:8443");
  });

  it("is undefined for something that is not a URL", () => {
    expect(hostOf("not a url")).toBeUndefined();
  });

  it("is undefined when the URL has no host", () => {
    expect(hostOf("file:///etc/passwd")).toBeUndefined();
  });
});

describe("normalizedBaseUrl", () => {
  it("drops every trailing slash, so a path can follow", () => {
    expect(normalizedBaseUrl("https://api.example.com/v1///")).toBe("https://api.example.com/v1");
  });

  it("trims stray whitespace, which an adapter built directly may carry", () => {
    expect(normalizedBaseUrl("  https://api.example.com/  ")).toBe("https://api.example.com");
  });

  it("is empty rather than undefined when nothing is configured", () => {
    expect(normalizedBaseUrl(undefined)).toBe("");
  });
});

describe("resolveHttpUrl", () => {
  it("resolves absolute, protocol-relative and relative hrefs", () => {
    expect(resolveHttpUrl("https://example.com/a", "https://base.test/")?.href).toBe(
      "https://example.com/a",
    );
    expect(resolveHttpUrl("//cdn.example.com/a.js", "https://base.test/")?.href).toBe(
      "https://cdn.example.com/a.js",
    );
    expect(resolveHttpUrl("/l/?uddg=x", "https://base.test/html/")?.href).toBe(
      "https://base.test/l/?uddg=x",
    );
  });

  it("rejects non-http schemes and unusable values", () => {
    expect(resolveHttpUrl("javascript:alert(1)", "https://base.test/")).toBeUndefined();
    expect(resolveHttpUrl("mailto:a@example.com", "https://base.test/")).toBeUndefined();
    expect(resolveHttpUrl("   ", "https://base.test/")).toBeUndefined();
    expect(resolveHttpUrl("/a", "not a base")).toBeUndefined();
  });
});

describe("isHostWithinDomain", () => {
  it("matches the domain and subdomains only on label boundaries", () => {
    expect(isHostWithinDomain("duckduckgo.com", "duckduckgo.com")).toBe(true);
    expect(isHostWithinDomain("html.duckduckgo.com", "duckduckgo.com")).toBe(true);
    expect(isHostWithinDomain("evilduckduckgo.com", "duckduckgo.com")).toBe(false);
    expect(isHostWithinDomain("DUCKDUCKGO.COM", "duckduckgo.com")).toBe(true);
  });

  it("ignores a trailing dot and rejects an empty domain", () => {
    expect(isHostWithinDomain("html.duckduckgo.com.", "duckduckgo.com")).toBe(true);
    expect(isHostWithinDomain("evil.", "")).toBe(false);
  });
});
