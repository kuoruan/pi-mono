import { describe, expect, it } from "vitest";

import { hostOf, normalizedBaseUrl, parseUrl } from "#src/support/url.ts";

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
