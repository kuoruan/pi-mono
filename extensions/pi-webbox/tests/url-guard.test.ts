/**
 * Unit tests for the `web_fetch` target guard.
 *
 * The static classification matrix is asserted directly; the resolution layer
 * takes an injected resolver so the guard's decisions are tested without
 * touching DNS.
 */

import { describe, expect, it, vi } from "vitest";

import type { ResolveHost } from "#src/fetch/url-guard.ts";
import {
  assertFetchableUrl,
  isBlockedHost,
  isIpLiteral,
  parseAndAssertHttpUrl,
} from "#src/fetch/url-guard.ts";
import { normalizeHostname } from "#src/support/url.ts";

describe("isBlockedHost — IPv4 literals", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "100.64.0.1",
    "100.127.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    // Leading zeros: `010` is decimal 10 here, so the address is RFC1918. A
    // `node:net` BlockList would call this "not an address" and let the name
    // through to DNS, so the difference is pinned rather than assumed.
    "010.0.0.1",
  ])("blocks %s", (host) => {
    expect(isBlockedHost(host)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.0.1", "100.128.0.1"])(
    "allows %s",
    (host) => {
      expect(isBlockedHost(host)).toBe(false);
    },
  );
});

describe("isBlockedHost — IPv6 literals", () => {
  it.each([
    "::",
    "::1",
    "[::1]",
    "fe80::1",
    "fe90::1",
    "febf::1",
    "fc00::1",
    "fd12:3456:789a::1",
    "fec0::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "[::ffff:7f00:1]",
    "::ffff:169.254.169.254",
    "[::ffff:a9fe:a9fe]",
    "::ffff:10.0.0.1",
    // IPv4-compatible (`::/96`), not mapped: BlockList folds `::ffff:` on its
    // own but would not classify this one.
    "::10.0.0.1",
  ])("blocks %s", (host) => {
    expect(isBlockedHost(host)).toBe(true);
  });

  it.each(["2606:4700:4700::1111", "2a00:1450:4001::1", "::ffff:8.8.8.8", "[::ffff:808:808]"])(
    "allows %s",
    (host) => {
      expect(isBlockedHost(host)).toBe(false);
    },
  );
});

describe("isBlockedHost — names", () => {
  it.each(["localhost", "localhost.", "api.localhost", "printer.local", ""])(
    "blocks %s",
    (host) => {
      expect(isBlockedHost(host)).toBe(true);
    },
  );

  // The fc/fd prefix test used to apply to *names*, refusing every domain
  // starting with those letters.
  it.each(["fcc.gov", "fdic.gov", "fda.gov", "fcbarcelona.com", "example.com"])(
    "allows %s",
    (host) => {
      expect(isBlockedHost(host)).toBe(false);
    },
  );
});

describe("normalizeHostname", () => {
  it("removes one layer of brackets and lowercases, and keeps a trailing dot", () => {
    expect(normalizeHostname("[::1]")).toBe("::1");
    expect(normalizeHostname("EXAMPLE.com")).toBe("example.com");
    // Dropping the trailing dot is each caller's own decision: the address path
    // must resolve the name exactly as written, so it survives here.
    expect(normalizeHostname("example.com.")).toBe("example.com.");
  });
});

describe("isIpLiteral", () => {
  it.each(["127.0.0.1", "::1", "::ffff:8.8.8.8"])("recognises %s", (host) => {
    expect(isIpLiteral(host)).toBe(true);
  });

  it.each(["example.com", "127.0.0.1.nip.io"])("rejects %s", (host) => {
    expect(isIpLiteral(host)).toBe(false);
  });
});

describe("parseAndAssertHttpUrl", () => {
  it("returns the parsed URL for a public target", () => {
    const parsed = parseAndAssertHttpUrl("https://example.com/x?y=1");
    expect(parsed.hostname).toBe("example.com");
    expect(parsed.pathname).toBe("/x");
  });

  it.each(["https://fcc.gov/", "https://fdic.gov/info", "https://fda.gov/"])(
    "allows the legitimate host %s",
    (url) => {
      expect(parseAndAssertHttpUrl(url).hostname).toBe(new URL(url).hostname);
    },
  );

  it.each([
    ["ftp://example.com", /Unsupported URL protocol: ftp:/],
    ["not a url", /Invalid URL: not a url/],
    ["http://[::ffff:169.254.169.254]/", /Refusing to fetch private\/loopback/],
    ["http://[::ffff:7f00:1]/", /Refusing to fetch private\/loopback/],
    ["https://user:pass@example.com/", /Credentials in the URL are not supported/],
    ["https://user@example.com/", /Credentials in the URL are not supported/],
  ])("rejects %s", (url, message) => {
    expect(() => parseAndAssertHttpUrl(url)).toThrow(message);
  });
});

const failingResolver = async (): Promise<string[]> => {
  throw new Error("ENOTFOUND");
};

const resolveTo =
  (...addresses: string[]): (() => Promise<string[]>) =>
  async () =>
    addresses;

describe("assertFetchableUrl", () => {
  it("allows a name that resolves to public addresses", async () => {
    const target = await assertFetchableUrl("https://example.com/x", resolveTo("93.184.216.34"));
    expect(target.url.hostname).toBe("example.com");
    expect(target.addresses).toEqual(["93.184.216.34"]);
  });

  it("resolves the name exactly as written, trailing dot included", async () => {
    const resolveHost = vi.fn<ResolveHost>(async () => ["93.184.216.34"]);

    await assertFetchableUrl("https://example.com./x", resolveHost);

    // Dropping the dot here would resolve a name the guard never classified.
    expect(resolveHost).toHaveBeenCalledWith("example.com.");
  });

  it.each([
    ["169.254.169.254"],
    ["127.0.0.1"],
    ["10.0.0.5"],
    ["::1"],
    ["::ffff:7f00:1"],
    ["93.184.216.34", "10.0.0.5"],
  ])("refuses a name resolving to %s", async (...addresses) => {
    await expect(
      assertFetchableUrl("https://rebind.example/x", resolveTo(...addresses)),
    ).rejects.toThrow(/resolves to a private address/);
  });

  it("refuses an empty resolution", async () => {
    await expect(assertFetchableUrl("https://nowhere.example/x", resolveTo())).rejects.toThrow(
      /resolves to a private address/,
    );
  });

  it("reports an unresolvable name without leaking the resolver error", async () => {
    await expect(assertFetchableUrl("https://gone.example/x", failingResolver)).rejects.toThrow(
      "Could not resolve host: gone.example",
    );
  });

  it("does not resolve IP literals", async () => {
    const resolver = vi.fn<() => Promise<string[]>>();
    const target = await assertFetchableUrl("https://8.8.8.8/x", resolver);
    expect(target.addresses).toEqual(["8.8.8.8"]);
    expect(resolver).not.toHaveBeenCalled();
  });

  it("rejects a private literal before any resolution", async () => {
    const resolver = vi.fn<() => Promise<string[]>>();
    await expect(assertFetchableUrl("http://[::ffff:169.254.169.254]/", resolver)).rejects.toThrow(
      /Refusing to fetch private\/loopback/,
    );
    expect(resolver).not.toHaveBeenCalled();
  });
});
