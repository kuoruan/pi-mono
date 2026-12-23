import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resetProxyDispatchers } from "#src/support/proxy-agents.ts";
import {
  noProxyMatch,
  parseProxySetting,
  routeFor,
  type ProxySetting,
} from "#src/support/proxy.ts";

const PROXY = "http://proxy.corp:8080";

/** Every variable this module reads, cleared before each case. */
const PROXY_VARS = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
] as const;

beforeEach(() => {
  for (const name of PROXY_VARS) delete process.env[name];
});

afterEach(async () => {
  for (const name of PROXY_VARS) delete process.env[name];
  await resetProxyDispatchers();
});

describe("parseProxySetting", () => {
  it("reads the mode names", () => {
    expect(parseProxySetting(undefined)).toEqual({ kind: "direct" });
    expect(parseProxySetting("direct")).toEqual({ kind: "direct" });
    expect(parseProxySetting("env")).toEqual({ kind: "env" });
  });

  it("keeps an http(s) proxy URL as written", () => {
    expect(parseProxySetting(PROXY)).toEqual({ kind: "proxy", url: PROXY });
    expect(parseProxySetting("https://user:pw@proxy.corp:8443")).toEqual({
      kind: "proxy",
      url: "https://user:pw@proxy.corp:8443",
    });
  });

  it("rejects what it cannot use, with the reason", () => {
    expect(parseProxySetting("socks5://proxy.corp:1080")).toEqual({
      kind: "invalid",
      reason: "unsupported proxy protocol: socks5:",
    });
    expect(parseProxySetting("nope")).toEqual({ kind: "invalid", reason: "not an http(s) URL" });
    // A host:port reads as a scheme to `URL`, so the protocol check catches it.
    expect(parseProxySetting("proxy.corp:8080")).toEqual({
      kind: "invalid",
      reason: "unsupported proxy protocol: proxy.corp:",
    });
    expect(parseProxySetting(42)).toEqual({
      kind: "invalid",
      reason: "expected a string or an object, got number",
    });
  });
});

describe("noProxyMatch", () => {
  it("matches nothing when NO_PROXY is unset", () => {
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(false);
  });

  it("matches everything with a wildcard", () => {
    process.env.NO_PROXY = "*";
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(true);
  });

  it("matches an exact host, a domain suffix and a leading dot", () => {
    process.env.NO_PROXY = "example.com,.corp.example,*.internal.example";
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(true);
    expect(noProxyMatch(new URL("https://api.example.com/x"))).toBe(true);
    expect(noProxyMatch(new URL("https://db.corp.example/x"))).toBe(true);
    expect(noProxyMatch(new URL("https://wiki.internal.example/x"))).toBe(true);
    expect(noProxyMatch(new URL("https://notexample.com/x"))).toBe(false);
  });

  it("ignores case and surrounding spaces", () => {
    process.env.NO_PROXY = " Example.COM , other.test ";
    expect(noProxyMatch(new URL("https://EXAMPLE.com/x"))).toBe(true);
    expect(noProxyMatch(new URL("https://other.test/x"))).toBe(true);
  });

  it("honours a port when the entry names one", () => {
    process.env.NO_PROXY = "example.com:8443";
    expect(noProxyMatch(new URL("https://example.com:8443/x"))).toBe(true);
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(false);
  });

  it("never echoes the value it could not parse, which may hold credentials", () => {
    for (const value of ["nope", "http://user:secret@ho st:8080", "http://user:secret@"]) {
      const setting = parseProxySetting(value);
      expect(setting.kind).toBe("invalid");
      expect(JSON.stringify(setting)).not.toContain("secret");
    }
  });

  it("matches a fully-qualified host and a bare IPv6 literal", () => {
    process.env.NO_PROXY = "example.com.,::1";
    expect(noProxyMatch(new URL("https://example.com./x"))).toBe(true);
    expect(noProxyMatch(new URL("https://[::1]/x"))).toBe(true);
  });

  it("leaves an entry carrying a scheme unmatched, as documented", () => {
    process.env.NO_PROXY = "http://example.com";
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(false);
  });

  it("reads the lower-case name too", () => {
    process.env.no_proxy = "example.com";
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(true);
  });

  it("falls through a blank upper-case name to the lower-case one", () => {
    process.env.NO_PROXY = "   ";
    process.env.no_proxy = "example.com";
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(true);
  });

  it("lets a non-blank upper-case name outrank the lower-case one", () => {
    process.env.NO_PROXY = "only.test";
    process.env.no_proxy = "example.com";
    expect(noProxyMatch(new URL("https://example.com/x"))).toBe(false);
    expect(noProxyMatch(new URL("https://only.test/x"))).toBe(true);
  });
});

describe("routeFor", () => {
  const direct: ProxySetting = { kind: "direct" };

  it("goes direct when the path says so", () => {
    process.env.HTTPS_PROXY = PROXY;
    expect(routeFor(direct, new URL("https://example.com/x"))).toEqual({ kind: "direct" });
  });

  it("uses the scheme's proxy in env mode, falling back to HTTP_PROXY", () => {
    process.env.HTTP_PROXY = PROXY;
    expect(routeFor({ kind: "env" }, new URL("http://example.com/x"))).toEqual({
      kind: "proxy",
      url: PROXY,
    });
    process.env.HTTPS_PROXY = "http://tls-proxy.corp:8080";
    expect(routeFor({ kind: "env" }, new URL("https://example.com/x"))).toEqual({
      kind: "proxy",
      url: "http://tls-proxy.corp:8080",
    });
  });

  it("goes direct in env mode when no variable applies", () => {
    expect(routeFor({ kind: "env" }, new URL("https://example.com/x"))).toEqual({ kind: "direct" });
  });

  it("falls through a blank upper-case proxy variable to the lower-case one", () => {
    process.env.HTTPS_PROXY = "";
    process.env.https_proxy = PROXY;
    expect(routeFor({ kind: "env" }, new URL("https://example.com/x"))).toEqual({
      kind: "proxy",
      url: PROXY,
    });
  });

  it("lets NO_PROXY exempt a request in either proxying mode", () => {
    process.env.NO_PROXY = "example.com";
    process.env.HTTPS_PROXY = PROXY;
    expect(routeFor({ kind: "env" }, new URL("https://example.com/x"))).toEqual({ kind: "direct" });
    expect(routeFor({ kind: "proxy", url: PROXY }, new URL("https://example.com/x"))).toEqual({
      kind: "direct",
    });
  });

  it("fails a request on a misconfigured setting instead of going direct", () => {
    expect(() =>
      routeFor({ kind: "invalid", reason: "not an http(s) URL" }, new URL("https://example.com/x")),
    ).toThrow("Proxy is misconfigured: not an http(s) URL");
    const error = (() => {
      try {
        routeFor(
          { kind: "invalid", reason: "not an http(s) URL" },
          new URL("https://example.com/x"),
        );
        return undefined;
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toMatchObject({ category: "configuration" });
  });

  it("fails a request when the environment's proxy URL is unusable", () => {
    process.env.HTTPS_PROXY = "ftp://proxy.corp:21";
    expect(() => routeFor({ kind: "env" }, new URL("https://example.com/x"))).toThrow(
      "Proxy is misconfigured: unsupported proxy protocol: ftp:",
    );
  });
});
