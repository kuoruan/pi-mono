import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSearchCallContext } from "#src/catalog/context.ts";
import { createPageFetcher } from "#src/fetch/page.ts";
import { requestTransport } from "#src/fetch/transport.ts";
import { SEARXNG_PROVIDER_META } from "#src/providers/searxng.ts";
import { createVendorRequest } from "#src/support/http.ts";
import { resetProxyDispatchers } from "#src/support/proxy-agents.ts";
import type { ProxySetting } from "#src/support/proxy.ts";

import { startTestProxy, type TestProxy } from "./support/proxy-server.ts";

let proxy: TestProxy;

beforeEach(async () => {
  proxy = await startTestProxy();
});

afterEach(async () => {
  delete process.env.NO_PROXY;
  await proxy.close();
  await resetProxyDispatchers();
});

describe("the page path under a proxy", () => {
  it("sends the request to the proxy and never resolves the name", async () => {
    const resolved: string[] = [];
    const fetcher = createPageFetcher({
      request: requestTransport,
      resolveHost: async (hostname) => {
        resolved.push(hostname);
        return ["93.184.216.34"];
      },
      proxy: { kind: "proxy", url: proxy.url },
    });

    const response = await fetcher.fetch("http://site.example/page", "text");

    expect(response.text).toContain("through the proxy");
    expect(proxy.seen).toEqual(["GET http://site.example/page"]);
    expect(resolved).toEqual([]);
  });

  it("still refuses a private literal before the proxy sees anything", async () => {
    const fetcher = createPageFetcher({
      request: requestTransport,
      resolveHost: async () => ["127.0.0.1"],
      proxy: { kind: "proxy", url: proxy.url },
    });

    await expect(fetcher.fetch("http://127.0.0.1:9/", "text")).rejects.toThrow(
      "Refusing to fetch non-public address: 127.0.0.1",
    );
    expect(proxy.seen).toEqual([]);
  });

  it("keeps resolving and pinning for a hop NO_PROXY exempts", async () => {
    const resolved: string[] = [];
    const seen: unknown[] = [];
    const fetcher = createPageFetcher({
      request: async (_target, init) => {
        seen.push(init);
        return { response: new Response("<html><body>direct</body></html>"), dispose: () => {} };
      },
      resolveHost: async () => {
        resolved.push("site.example");
        return ["93.184.216.34"];
      },
      proxy: { kind: "proxy", url: proxy.url },
    });
    process.env.NO_PROXY = "site.example";

    const response = await fetcher.fetch("http://site.example/page", "text");

    expect(response.text).toContain("direct");
    expect(resolved).toEqual(["site.example"]);
    expect(seen).toEqual([
      {
        signal: undefined,
        headers: expect.any(Object),
        addresses: ["93.184.216.34"],
        proxy: undefined,
      },
    ]);
    expect(proxy.seen).toEqual([]);
  });
});

describe("a provider's own request under a proxy", () => {
  it("routes through the proxy and returns the response", async () => {
    const setting: ProxySetting = { kind: "proxy", url: proxy.url };
    const request = createVendorRequest(undefined, setting);

    const response = await request("http://api.example/v1/search", { method: "GET" });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("through the proxy");
    expect(proxy.seen).toEqual(["GET http://api.example/v1/search"]);
  });

  it("reaches the adapter through the proxy setting the load hands it", async () => {
    await SEARXNG_PROVIDER_META.search?.run(
      "proxy question",
      createSearchCallContext({
        creds: { baseUrl: "http://search.example" },
        runtime: { proxy: { kind: "proxy", url: proxy.url } },
        maxResults: 1,
        signal: new AbortController().signal,
      }),
    );

    expect(proxy.seen).toEqual([
      "GET http://search.example/search?q=proxy+question&format=json&safesearch=0",
    ]);
  });

  it("still returns a vendor request function when the path is direct", () => {
    expect(typeof createVendorRequest(undefined, { kind: "direct" })).toBe("function");
    expect(typeof createVendorRequest(undefined)).toBe("function");
  });
});

describe("a proxy that cannot be reached", () => {
  // Port 1 is never listening: the failure must surface, not fall back to direct.
  const deadProxy = "http://127.0.0.1:1";

  it("fails the page request instead of going direct", async () => {
    const fetcher = createPageFetcher({
      request: requestTransport,
      resolveHost: async () => ["93.184.216.34"],
      proxy: { kind: "proxy", url: deadProxy },
    });

    await expect(fetcher.fetch("http://site.example/page", "text")).rejects.toThrow(
      /ECONNREFUSED|connect|fetch failed/i,
    );
  });

  it("fails a provider's own request instead of going direct", async () => {
    const request = createVendorRequest(undefined, { kind: "proxy", url: deadProxy });

    await expect(request("http://api.example/v1/search", { method: "GET" })).rejects.toThrow(
      /ECONNREFUSED|connect|fetch failed/i,
    );
  });
});

describe("the transport's pin-or-proxy contract", () => {
  it("refuses one request that would both pin and proxy", async () => {
    await expect(
      requestTransport(new URL("http://example.com/x"), {
        headers: {},
        addresses: ["93.184.216.34"],
        proxy: "http://127.0.0.1:1",
      }),
    ).rejects.toThrow("Refusing to pin and proxy example.com in one request");
  });
});
