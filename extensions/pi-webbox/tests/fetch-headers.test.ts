/** Custom request headers: scoped provider headers and redirect safety. */

import { describe, expect, it } from "vitest";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { runWebboxCommand, createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { respondWith, transportCalls } from "./support/transport.ts";

const { stub } = useProviderServer();

// status is a display surface, not a validation surface: a bogus env pin is
// reported honestly and only fails when a tool actually executes.
describe("custom request headers", () => {
  it("sends a provider's api header with its own request", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { "X-Integration": "acme" } } } });
    const sent = stub(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "hello" }, undefined, undefined, createMockCtx());

    expect(sent[0]?.headers.get("x-integration")).toBe("acme");
    // The adapter's own credential is untouched.
    expect(sent[0]?.headers.get("x-subscription-token")).toBe("k");
  });

  it("lets a configured header replace the adapter's own, keeping one value", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({
      provider: "tavily",
      headers: { tavily: { api: { authorization: "Bearer proxy-token" } } },
    });
    const sent = stub(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(JSON.stringify({ results: [{ url: "https://x.com", raw_content: "x" }] }), {
          status: 200,
        }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());

    // Case-insensitively one value: the configured spelling wins.
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer proxy-token");
  });

  it("drops a header that would rewrite the request's own framing", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { Host: "elsewhere.test" } } } });
    const sent = stub(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "hello" }, undefined, undefined, createMockCtx());

    expect(sent[0]?.headers.get("host")).not.toBe("elsewhere.test");
  });

  it("sends target headers only to the origin they were configured for", async () => {
    writeConfig({
      provider: { fetch: "http" },
      headers: { http: { target: { "https://ex.com": { "X-Target": "1" } } } },
    });
    const { captured } = await registerAndCapture();

    respondWith(
      new Response("<p>a</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://ex.com/page" }, undefined, undefined, createMockCtx());
    expect(transportCalls[0]?.headers["X-Target"]).toBe("1");

    respondWith(
      new Response("<p>b</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://other.test/page" }, undefined, undefined, createMockCtx());
    expect(transportCalls[1]?.headers["X-Target"]).toBeUndefined();
  });

  it("sends the http provider's target headers, not the shared provider's", async () => {
    // A shared provider that cannot fetch falls back to `http`, so the page
    // fetch belongs to `http`: its target set applies, the search provider's
    // one is accepted and reported but never sent.
    writeConfig({
      provider: "brave",
      headers: {
        brave: { target: { "*": { "X-Brave-Target": "from-search" } } },
        http: { target: { "*": { "X-Http-Target": "from-http" } } },
      },
    });
    const { captured } = await registerAndCapture();

    respondWith(
      new Response("<p>a</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://ex.com/page" }, undefined, undefined, createMockCtx());
    expect(transportCalls[0]?.headers["X-Http-Target"]).toBe("from-http");
    expect(transportCalls[0]?.headers["X-Brave-Target"]).toBeUndefined();
  });

  it("marks the header half a built-in provider never sends", async () => {
    writeConfig({
      provider: { search: "brave", fetch: "http" },
      headers: {
        brave: { target: { "*": { "X-Brave-Target": "s3cret-brave" } } },
        http: { api: { "X-Http-Api": "s3cret-api" } },
      },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });

    await runWebboxCommand(captured, "status", ctx);
    const report = String(ctx.ui.notify.mock.calls[0]?.[0] ?? "");

    expect(report).toContain("headers 1 target origin (not used by this provider)");
    expect(report).toContain("headers 1 api (not used by this provider)");
    expect(report).not.toContain("s3cret");
  });

  it("reports headers for a provider that declares no connection", async () => {
    writeConfig({
      provider: { fetch: "http" },
      headers: {
        http: {
          target: {
            "https://ex.com": { "X-Target": "1" },
            "https://ex.com/path": { "X-Bad": "2" },
          },
        },
      },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });

    await runWebboxCommand(captured, "status", ctx);
    const report = String(ctx.ui.notify.mock.calls[0]?.[0] ?? "");

    // `http` has no connection, so this line exists because of its headers.
    expect(report).toContain("http: headers 1 target origin, 1 dropped");
  });

  it("reports header counts in status, never a value", async () => {
    writeConfig({
      provider: "tavily",
      headers: { tavily: { api: { "X-Secret": "s3cret-value" } } },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });

    await runWebboxCommand(captured, "status", ctx);
    const report = String(ctx.ui.notify.mock.calls[0]?.[0] ?? "");

    expect(report).toContain("headers 1 api");
    expect(report).not.toContain("s3cret-value");
  });
});

describe("api headers across redirects", () => {
  it("keeps them on a same-origin redirect", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { "X-Integration": "acme" } } } });
    stub(
      (u) => u.includes("api.search.brave.com/res/v1/web/search"),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://api.search.brave.com/res/v1/web/search-moved" },
        }),
    );
    const moved = stub(
      (u) => u.includes("web/search-moved"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "hello" }, undefined, undefined, createMockCtx());

    expect(moved[0]?.headers.get("x-integration")).toBe("acme");
  });

  it("drops them at the first cross-origin hop, and never restores them", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { "X-Integration": "acme" } } } });
    stub(
      (u) => u.includes("api.search.brave.com/res/v1/web/search"),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://mirror.test/search-moved" },
        }),
    );
    const mirror = stub(
      (u) => u.includes("mirror.test/search-moved"),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://api.search.brave.com/res/v1/web/search-final" },
        }),
    );
    const final = stub(
      (u) => u.includes("web/search-final"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "hello" }, undefined, undefined, createMockCtx());

    // Nothing that authorizes the request leaves the endpoint's origin: not the
    // configured header and not the adapter's own.
    expect(mirror[0]?.headers.get("x-integration")).toBeNull();
    expect(mirror[0]?.headers.get("x-subscription-token")).toBeNull();
    // Back on the original origin, and still without them: the first
    // cross-origin hop ends it for the whole chain.
    expect(final[0]?.headers.get("x-integration")).toBeNull();
    expect(final[0]?.headers.get("x-subscription-token")).toBeNull();
    expect(final[0]?.headers.get("accept")).toBe("application/json");
  });

  it("strips the adapter's own Authorization along with the configured headers", async () => {
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina", headers: { jina: { api: { "X-Integration": "acme" } } } });
    const first = stub(
      (u) => u.includes("s.jina.ai"),
      () =>
        new Response(null, { status: 302, headers: { location: "https://mirror.test/search" } }),
    );
    const mirror = stub(
      (u) => u.includes("mirror.test/search"),
      () => new Response(JSON.stringify({ code: 200, status: 20000, data: [] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "hello" }, undefined, undefined, createMockCtx());

    // In place on the endpoint's own origin...
    expect(first[0]?.headers.get("authorization")).toBe("Bearer k");
    expect(first[0]?.headers.get("x-integration")).toBe("acme");
    // ...and gone once the chain leaves it.
    expect(mirror[0]?.headers.get("authorization")).toBeNull();
    expect(mirror[0]?.headers.get("x-integration")).toBeNull();
  });
});
