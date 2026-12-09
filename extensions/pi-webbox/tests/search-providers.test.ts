/**
 * `web_search` and the search adapters it drives.
 *
 * The tool's registration and `web_fetch` behaviour live in `index.test.ts`.
 */

import { readFileSync, rmSync } from "node:fs";

import { HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getConfigPath } from "#src/config/config.ts";
import { SEARXNG_DEFAULT_URL, SEARXNG_PROVIDER_META } from "#src/providers/searxng.ts";
import type { SearchDetails } from "#src/tools/web-search.ts";

import {
  answerSelects,
  createMockCtx,
  registerAndCapture,
  type Sent,
  stubProviderOn,
  writeConfig,
} from "./support/index.ts";
import { resetTransport } from "./support/transport.ts";

// Provider adapters call the global `fetch`, which msw intercepts. The direct
// `web_fetch` fetch runs on its own undici dispatcher (src/fetch/transport.ts)
// that msw cannot see, so this load gets a page fetcher over stub ports.
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const CONFIG_PATH = getConfigPath();

/**
 * Answers every provider request whose URL satisfies `match`, recording what
 * was sent so a test can assert the credential, the query string or the body.
 *
 * @param match - URL predicate, mirroring the old stub's `match` field.
 * @param reply - The response to hand back.
 * @returns The requests recorded so far, appended to as they arrive.
 */
/**
 * Answers every provider request whose URL satisfies `match`.
 *
 * @param match - URL predicate.
 * @param reply - The response to hand back.
 * @returns The recorded requests.
 */
function stubProvider(match: (url: string) => boolean, reply: () => Response): Sent[] {
  return stubProviderOn(server, match, reply);
}

const youcomSearchKey = async () => {
  const sent = stubProvider(
    (u) => u.includes("ydc-index.io/v1/search"),
    () => HttpResponse.json({ results: { web: [] } }),
  );
  const { captured } = registerAndCapture();
  await captured.tools
    .get("web_search")
    ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
  return sent[0]?.headers.get("X-API-Key") ?? undefined;
};

/** The `provider` enum `web_search` bakes into its registered schema. */
interface ProviderEnumSchema {
  properties: { provider: { anyOf: ProviderEnumEntry[]; description: string } };
}

/** One literal of that enum. */
interface ProviderEnumEntry {
  const: string;
}

/** The enum's names and its description, as a test reads them. */
interface ProviderEnumView {
  names: string[];
  description: string;
}

/** A syscall error Node hangs off a rejected `fetch`. */
interface ErrorCause {
  cause: { code: string };
}

function providerEnum(
  captured: ReturnType<typeof registerAndCapture>["captured"],
): ProviderEnumSchema {
  return captured.tools.get("web_search")?.parameters as unknown as ProviderEnumSchema;
}

function providerSchema(
  captured: ReturnType<typeof registerAndCapture>["captured"],
): ProviderEnumView {
  const params = providerEnum(captured);
  return {
    names: params.properties.provider.anyOf.map((e) => e.const),
    description: params.properties.provider.description,
  };
}

beforeEach(() => {
  resetTransport();
  rmSync(CONFIG_PATH, { force: true });
});

describe("web_search.execute — provider-independent behavior", () => {
  it("clamps max_results to [1,10]", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const sent = stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "x", max_results: 99 },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(new URL(sent[0].url).searchParams.get("count")).toBe("10");
  });

  it("defaults to brave when no provider configured", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const sent = stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () =>
        new Response(
          JSON.stringify({
            web: { results: [{ title: "T", url: "https://x", description: "snip" }] },
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect((r!.details as SearchDetails).backend).toBe("brave");
    expect(sent[0].url).toContain("api.search.brave.com");
  });

  it("keeps serving the provider it was registered with after a save drops the slot", async () => {
    // A save that changes the tool set only lands on the next load; until then
    // the registered tool keeps its binding instead of re-reading the file and
    // silently re-pointing itself.
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const sent = stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    writeConfig({ provider: { fetch: "exa" } });
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());

    expect((r!.details as SearchDetails).backend).toBe("brave");
    expect(sent[0].url).toContain("api.search.brave.com");
  });

  it("ignores WEB_SEARCH_PROVIDER", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    process.env.WEB_SEARCH_PROVIDER = "tavily";
    try {
      const sent = stubProvider(
        (u) => u.includes("api.search.brave.com"),
        () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
      );
      const { captured } = registerAndCapture();
      const r = await captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());

      expect((r!.details as SearchDetails).backend).toBe("brave");
      expect(sent[0].url).toContain("api.search.brave.com");
    } finally {
      delete process.env.WEB_SEARCH_PROVIDER;
    }
  });

  it("fails a missing key before any network call", async () => {
    writeConfig({ provider: "brave" });
    const sent = stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/Provider "brave" needs an API key/);
    // The refusal is the call's whole answer: no request may leave.
    expect(sent).toHaveLength(0);
  });

  it("treats empty-string env key as unset", async () => {
    process.env.EXA_API_KEY = "";
    writeConfig({ provider: "exa", apiKeys: { exa: "" } });
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/Provider "exa" needs an API key/);
  });
});

describe("config round-trip with all providers", () => {
  it("preserves keys for all providers when switching", async () => {
    writeConfig({
      provider: "brave",
      apiKeys: {
        brave: "brave-key",
        tavily: "tavily-key",
        jina: "jina-key",
        firecrawl: "firecrawl-key",
      },
    });
    const { captured } = registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select
      .mockResolvedValueOnce("Firecrawl (configured)")
      .mockResolvedValueOnce("Built-in HTTP (configured)");
    // Firecrawl declares a base URL, and the URL is asked for before the key:
    // an empty answer keeps the declared default.
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("new-firecrawl-key");
    await captured.commands.get("webbox")?.handler("config", ctx as never);
    const saved = JSON.parse(readFileSync(CONFIG_PATH, "utf-8"));
    expect(saved.provider).toEqual({ search: "firecrawl", fetch: "http" });
    expect(saved.apiKeys.brave).toBe("brave-key");
    expect(saved.apiKeys.tavily).toBe("tavily-key");
    expect(saved.apiKeys.jina).toBe("jina-key");
    expect(saved.apiKeys.firecrawl).toBe("new-firecrawl-key");
  });
});

describe("web_search.execute — searxng", () => {
  const SEARXNG_OK_BODY = JSON.stringify({
    results: [
      { title: "T1", url: "https://result.example/1", content: "snippet 1" },
      { title: "T2", url: "https://result.example/2", content: "snippet 2" },
    ],
  });

  it("uses env URL (wins over config and default)", async () => {
    process.env.SEARXNG_URL = "http://env-host:9000";
    writeConfig({ provider: "searxng", baseUrls: { searxng: "http://config-host:7000" } });
    const sent = stubProvider(
      (u) => u.startsWith("http://env-host:9000/"),
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "hello" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    const url = new URL(sent[0].url);
    expect(`${url.protocol}//${url.host}`).toBe("http://env-host:9000");
    expect(url.pathname).toBe("/search");
    expect(url.searchParams.get("q")).toBe("hello");
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.get("safesearch")).toBe("0");
    expect(url.searchParams.has("count")).toBe(false);
  });

  it("falls back to config URL when env is unset", async () => {
    writeConfig({ provider: "searxng", baseUrls: { searxng: "http://config-host:7000" } });
    const sent = stubProvider(
      (u) => u.startsWith("http://config-host:7000/"),
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(new URL(sent[0].url).host).toBe("config-host:7000");
  });

  it("falls back to default URL (http://localhost:8080) when neither env nor config is set", async () => {
    writeConfig({ provider: "searxng" });
    const sent = stubProvider(
      (u) => u.startsWith("http://localhost:8080/"),
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(new URL(sent[0].url).host).toBe("localhost:8080");
  });

  it("trailing slash on baseUrl does not produce a double-slash", async () => {
    process.env.SEARXNG_URL = "http://host:8080/";
    writeConfig({ provider: "searxng" });
    const sent = stubProvider(
      (u) => u.includes("host:8080"),
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].url).not.toMatch(/\/\/search/);
    expect(new URL(sent[0].url).pathname).toBe("/search");
  });

  it("multiple trailing slashes on baseUrl are all stripped", async () => {
    process.env.SEARXNG_URL = "http://host:8080///";
    writeConfig({ provider: "searxng" });
    const sent = stubProvider(
      (u) => u.includes("host:8080"),
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].url).not.toMatch(/\/\/search/);
    expect(new URL(sent[0].url).pathname).toBe("/search");
  });

  it("sends Bearer Authorization only when an API key is configured", async () => {
    process.env.SEARXNG_API_KEY = "env-bearer";
    writeConfig({ provider: "searxng" });
    const sent = stubProvider(
      () => true,
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].headers.get("Authorization")).toBe("Bearer env-bearer");
  });

  it("omits Authorization when no API key is configured", async () => {
    writeConfig({ provider: "searxng" });
    const sent = stubProvider(
      () => true,
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].headers.get("Authorization")).toBeNull();
  });

  it("falls back to config apiKeys.searxng when env is unset", async () => {
    writeConfig({ provider: "searxng", apiKeys: { searxng: "config-bearer" } });
    const sent = stubProvider(
      () => true,
      () => new Response(SEARXNG_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].headers.get("Authorization")).toBe("Bearer config-bearer");
  });

  it("slices results to max_results", async () => {
    writeConfig({ provider: "searxng" });
    stubProvider(
      () => true,
      () =>
        new Response(
          JSON.stringify({
            results: Array.from({ length: 8 }, (_, i) => ({
              title: `T${i}`,
              url: `https://r/${i}`,
              content: `snip ${i}`,
            })),
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "x", max_results: 3 },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect((r!.details as SearchDetails).results).toHaveLength(3);
  });

  it("returns no-results envelope on empty results array", async () => {
    writeConfig({ provider: "searxng" });
    stubProvider(
      () => true,
      () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
  });

  it("wraps non-2xx as 'SearXNG Search API error (status)'", async () => {
    writeConfig({ provider: "searxng" });
    stubProvider(
      () => true,
      () => new Response("oops", { status: 500 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/SearXNG Search API error \(500\)/);
  });

  it("403 attaches the 'JSON output may be disabled' hint", async () => {
    writeConfig({ provider: "searxng" });
    stubProvider(
      () => true,
      () => new Response("forbidden", { status: 403 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/JSON output disabled/);
  });

  it("401 attaches the 'reverse-proxy rejected the Bearer token' hint", async () => {
    writeConfig({ provider: "searxng", apiKeys: { searxng: "bad-bearer" } });
    stubProvider(
      () => true,
      () => new Response("unauthorized", { status: 401 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/rejected the Bearer token.*SEARXNG_API_KEY/);
  });

  it("normalizes missing fields on result rows to empty strings", async () => {
    writeConfig({ provider: "searxng" });
    stubProvider(
      () => true,
      () => new Response(JSON.stringify({ results: [{}] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(r?.details).toMatchObject({ results: [{ title: "", url: "", snippet: "" }] });
  });
});

describe("SEARXNG_PROVIDER_META", () => {
  // The meta drives downstream introspection — which environment variables may
  // supply each field, what `status` prints, what the picker asks for — and
  // SearXNG is the built-in whose key and base URL are both declared there.
  it("declares SEARXNG_API_KEY as an optional key", () => {
    expect(SEARXNG_PROVIDER_META.connection?.apiKey).toEqual({
      required: false,
      env: ["SEARXNG_API_KEY"],
    });
  });

  it("declares SEARXNG_URL as the required base URL, with its default", () => {
    expect(SEARXNG_PROVIDER_META.connection?.baseUrl).toEqual({
      required: true,
      env: ["SEARXNG_URL"],
      default: SEARXNG_DEFAULT_URL,
    });
  });
});

// ---------------------------------------------------------------------------
// Ollama provider-specific tests
// ---------------------------------------------------------------------------
// Ollama is structurally similar to SearXNG (self-hosted, required base URL
// with a default, optional API key): a missing or non-http(s) URL never reaches
// the adapter — the pre-call readiness check refuses the provider first.
// PROVIDER_MATRIX because the optional key breaks the generic "no key" test.

describe("web_search.execute — ollama", () => {
  const OLLAMA_OK_BODY = JSON.stringify({
    results: [
      { title: "T1", url: "https://result.example/1", content: "snippet 1" },
      { title: "T2", url: "https://result.example/2", content: "snippet 2" },
    ],
  });

  it("uses env URL (wins over config and default)", async () => {
    process.env.OLLAMA_HOST = "http://env-host:9000";
    writeConfig({ provider: "ollama", baseUrls: { ollama: "http://config-host:7000" } });
    const sent = stubProvider(
      (u) => u.startsWith("http://env-host:9000/"),
      () => new Response(OLLAMA_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "hello" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    const callUrl = new URL(sent[0].url);
    expect(`${callUrl.protocol}//${callUrl.host}`).toBe("http://env-host:9000");
    expect(callUrl.pathname).toBe("/api/web_search");
    const body = JSON.parse(sent[0].body);
    expect(body.query).toBe("hello");
    // The call named no max_results, so the tool's default (5) goes out.
    expect(body.max_results).toBe(5);
  });

  it("falls back to config URL when env is unset", async () => {
    writeConfig({ provider: "ollama", baseUrls: { ollama: "http://config-host:7000" } });
    const sent = stubProvider(
      (u) => u.startsWith("http://config-host:7000/"),
      () => new Response(OLLAMA_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(new URL(sent[0].url).host).toBe("config-host:7000");
  });

  it("falls back to default URL (http://localhost:11434) when neither env nor config is set", async () => {
    writeConfig({ provider: "ollama" });
    const sent = stubProvider(
      (u) => u.startsWith("http://localhost:11434/"),
      () => new Response(OLLAMA_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(new URL(sent[0].url).host).toBe("localhost:11434");
  });

  it("trailing slash on baseUrl does not produce a double-slash", async () => {
    process.env.OLLAMA_HOST = "http://host:11434/";
    writeConfig({ provider: "ollama" });
    const sent = stubProvider(
      (u) => u.includes("host:11434"),
      () => new Response(OLLAMA_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].url).not.toMatch(/\/\/api/);
  });

  it("sends Bearer Authorization when API key is configured", async () => {
    process.env.OLLAMA_API_KEY = "test-key";
    writeConfig({ provider: "ollama" });
    const sent = stubProvider(
      () => true,
      () => new Response(OLLAMA_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].headers.get("Authorization")).toBe("Bearer test-key");
  });

  it("omits Authorization when no API key is configured", async () => {
    writeConfig({ provider: "ollama" });
    const sent = stubProvider(
      () => true,
      () => new Response(OLLAMA_OK_BODY, { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].headers.get("Authorization")).toBeNull();
  });

  it("returns no-results envelope on empty results array", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      () => true,
      () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
  });

  it("wraps non-2xx as 'Ollama Search API error (status)'", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      () => true,
      () => new Response("oops", { status: 500 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/Ollama Search API error \(500\)/);
  });

  it("401 attaches the 'ollama signin' hint", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      () => true,
      () => new Response("unauthorized", { status: 401 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/ollama signin/);
  });

  it("404 attaches the 'may not support web search' hint", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      () => true,
      () => new Response("not found", { status: 404 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/may not support web search/);
  });

  it("normalizes missing fields on result rows to empty strings", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      () => true,
      () => new Response(JSON.stringify({ results: [{}] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    const result = (r!.details as SearchDetails).results?.[0];
    expect(result?.title).toBe("");
    expect(result?.url).toBe("");
    expect(result?.snippet).toBe("");
  });
});

describe("web_search.execute — ollama network errors", () => {
  it("surfaces connection-refused with actionable hint", async () => {
    writeConfig({ provider: "ollama" });
    const connRefusedError = new TypeError("fetch failed");
    (connRefusedError as unknown as ErrorCause).cause = { code: "ECONNREFUSED" };
    // msw turns a thrown handler into a 500 response; a rejected fetch is what
    // the adapter maps, so that is what this test injects.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(connRefusedError);
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/Could not connect to Ollama.*Make sure Ollama is running/);
    fetchSpy.mockRestore();
  });
});

describe("web_search.execute — youcom", () => {
  it("uses env key", async () => {
    process.env.YOUCOM_API_KEY = "env-key";
    writeConfig({ provider: "youcom" });
    const sent = stubProvider(
      (u) => u.includes("ydc-index.io/v1/search"),
      () =>
        new Response(
          JSON.stringify({
            results: {
              web: [{ title: "T", url: "https://x", description: "snip", snippets: ["snip"] }],
            },
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "hello", max_results: 3 },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(sent[0].headers.get("X-API-Key")).toBe("env-key");
  });

  it("accepts You.com's canonical YDC_API_KEY", async () => {
    process.env.YDC_API_KEY = "ydc-key";
    writeConfig({ provider: "youcom" });
    expect(await youcomSearchKey()).toBe("ydc-key");
  });

  it("keeps YOUCOM_API_KEY first when both are set", async () => {
    process.env.YOUCOM_API_KEY = "youcom-key";
    process.env.YDC_API_KEY = "ydc-key";
    writeConfig({ provider: "youcom" });
    expect(await youcomSearchKey()).toBe("youcom-key");
  });

  it("prefers YDC_API_KEY over a config key, like any env key", async () => {
    process.env.YDC_API_KEY = "ydc-key";
    writeConfig({ provider: "youcom", apiKeys: { youcom: "config-key" } });
    expect(await youcomSearchKey()).toBe("ydc-key");
  });

  it("falls back to config key", async () => {
    writeConfig({ provider: "youcom", apiKeys: { youcom: "config-key" } });
    const sent = stubProvider(
      (u) => u.includes("ydc-index.io/v1/search"),
      () =>
        new Response(
          JSON.stringify({
            results: {
              web: [{ title: "T", url: "https://x", description: "snip", snippets: ["snip"] }],
            },
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(sent[0].headers.get("X-API-Key")).toBe("config-key");
  });

  it("throws when no key configured", async () => {
    writeConfig({ provider: "youcom" });
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/Provider "youcom" needs an API key/);
  });

  it("returns no-results envelope on empty results", async () => {
    process.env.YOUCOM_API_KEY = "k";
    writeConfig({ provider: "youcom" });
    stubProvider(
      (u) => u.includes("ydc-index.io/v1/search"),
      () => new Response(JSON.stringify({ results: {} }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
  });

  it("wraps non-2xx as 'You.com Search API error (status)'", async () => {
    process.env.YOUCOM_API_KEY = "k";
    writeConfig({ provider: "youcom" });
    stubProvider(
      (u) => u.includes("ydc-index.io/v1/search"),
      () => new Response("rate limit", { status: 429 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/You\.com Search API error \(429\)/);
  });

  it("tolerates missing fields in results", async () => {
    process.env.YOUCOM_API_KEY = "k";
    writeConfig({ provider: "youcom" });
    stubProvider(
      (u) => u.includes("ydc-index.io/v1/search"),
      () => new Response(JSON.stringify({ results: { web: [{}] } }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(r?.details).toMatchObject({ results: [{ title: "", url: "", snippet: "" }] });
  });
});

describe("web_search.execute — per-call provider override", () => {
  it("routes to the override provider when its key is configured", async () => {
    // Active provider is brave (with key), but the call asks for tavily.
    process.env.BRAVE_SEARCH_API_KEY = "brave-key";
    process.env.TAVILY_API_KEY = "tavily-key";
    writeConfig({ provider: "brave" });
    const sent = stubProvider(
      (u) => u.includes("api.tavily.com"),
      () =>
        new Response(
          JSON.stringify({ results: [{ title: "T", url: "https://x", content: "snip" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "hello", provider: "tavily" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect((r!.details as SearchDetails).backend).toBe("tavily");
    expect(sent[0].url).toContain("api.tavily.com");
    const body = JSON.parse(sent[0].body);
    expect(body.api_key).toBe("tavily-key");
  });

  it("override works with config-file key (no env var)", async () => {
    writeConfig({ provider: "brave", apiKeys: { brave: "brave-key", exa: "exa-config-key" } });
    const sent = stubProvider(
      (u) => u.includes("api.exa.ai"),
      () =>
        new Response(
          JSON.stringify({ results: [{ title: "T", url: "https://x", text: "snip" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "x", provider: "exa" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect((r!.details as SearchDetails).backend).toBe("exa");
    const headers = sent[0].headers;
    expect(headers.get("x-api-key")).toBe("exa-config-key");
  });

  it("override resolves baseUrl for self-hosted providers (searxng)", async () => {
    process.env.SEARXNG_URL = "http://override-host:9090";
    // Active provider is brave; override to searxng should pick up SEARXNG_URL.
    process.env.BRAVE_SEARCH_API_KEY = "brave-key";
    writeConfig({ provider: "brave" });
    const sent = stubProvider(
      (u) => u.startsWith("http://override-host:9090/"),
      () =>
        new Response(
          JSON.stringify({
            results: [{ title: "T", url: "https://x", content: "snip" }],
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "x", provider: "searxng" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect((r!.details as SearchDetails).backend).toBe("searxng");
    expect(new URL(sent[0].url).host).toBe("override-host:9090");
  });

  it("override throws when the named provider has no key configured (no silent fallback)", async () => {
    // Active provider brave has a key, but the override (exa) does not.
    process.env.BRAVE_SEARCH_API_KEY = "brave-key";
    writeConfig({ provider: "brave" });
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.(
          "tc",
          { query: "x", provider: "exa" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Provider "exa" needs an API key/);
  });

  it("override with an unknown provider name throws a clear error", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "brave-key";
    writeConfig({ provider: "brave" });
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.(
          "tc",
          { query: "x", provider: "nonexistent" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Unknown web_search provider: "nonexistent"/);
  });

  it("override omitted falls back to config.provider (default path unchanged)", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "brave-key";
    writeConfig({ provider: "brave" });
    const sent = stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () =>
        new Response(
          JSON.stringify({
            web: { results: [{ title: "T", url: "https://x", description: "snip" }] },
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect((r!.details as SearchDetails).backend).toBe("brave");
    expect(sent[0].url).toContain("api.search.brave.com");
  });

  it("schema exposes only configured providers and identifies the default", () => {
    process.env.EXA_API_KEY = "exa-key";
    process.env.JINA_API_KEY = "jina-key";
    writeConfig({ provider: "exa" });
    const { captured } = registerAndCapture();
    const params = providerEnum(captured);
    const literals = params.properties.provider?.anyOf?.map((e) => e.const) ?? [];
    // The local providers satisfy their declaration out of the box (a default
    // URL, an optional key), so they are offered too.
    expect(literals).toEqual(["exa", "jina", "searxng", "ollama"]);
    expect(params.properties.provider.description).toContain(
      "Default provider: exa (source: config)",
    );
  });

  it("schema keeps the built-in default when no provider is configured", () => {
    const { captured } = registerAndCapture();
    const params = providerEnum(captured);
    const literals = params.properties.provider?.anyOf?.map((e) => e.const) ?? [];
    expect(literals).toEqual(["brave", "searxng", "ollama"]);
    expect(params.properties.provider.description).toContain(
      "Default provider: brave (source: default)",
    );
  });

  it("does not register web_search when the search slot names an unknown provider", () => {
    // An unknown name is a slot error (ADR 0002): the slot is reported by
    // `/webbox status` and its tool is not registered, rather than advertising a
    // provider that could never answer.
    process.env.EXA_API_KEY = "exa-key";
    writeConfig({ provider: { search: "unknown" } });
    const { captured } = registerAndCapture();
    expect(captured.tools.has("web_search")).toBe(false);
    expect(captured.tools.has("web_fetch")).toBe(true);
    expect(captured.commands.has("webbox")).toBe(true);
  });
});

describe("web_search provider schema tracks the configured providers (#204)", () => {
  it("a configured Tavily is offered first — an unconfigured brave is not advertised", () => {
    writeConfig({ provider: "tavily", apiKeys: { tavily: "tvly-key" } });
    const { captured } = registerAndCapture();
    const schema = providerSchema(captured);
    expect(schema.names).toEqual(["tavily", "searxng", "ollama"]);
    expect(schema.description).not.toContain("brave");
    expect(schema.description).toContain("Default provider: tavily (source: config)");
  });

  it("a /webbox save refreshes the schema without a restart", async () => {
    const { captured } = registerAndCapture();
    expect(providerSchema(captured).names).toEqual(["brave", "searxng", "ollama"]); // nothing configured yet

    const ctx = createMockCtx({ hasUI: true });
    const input = ctx.ui.input;
    answerSelects(ctx, "Tavily", "Built-in HTTP");
    input.mockResolvedValueOnce("tvly-key").mockResolvedValueOnce("");
    await captured.commands.get("webbox")?.handler("config", ctx as never);

    const schema = providerSchema(captured);
    expect(schema.names).toEqual(["tavily", "searxng", "ollama"]);
    expect(schema.description).toContain("Default provider: tavily (source: config)");
  });

  it("an unchanged /webbox run leaves the schema as registered", async () => {
    writeConfig({ provider: "tavily", apiKeys: { tavily: "tvly-key" } });
    const { captured } = registerAndCapture();
    const before = captured.tools.get("web_search");
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await captured.commands.get("webbox")?.handler("config", ctx as never);
    expect(captured.tools.get("web_search")).toBe(before);
  });
});

// The per-call override is the only precedence tier left above the config: it
// targets another provider for one call without touching persisted state, and
// it is validated on its own so a bogus configured name cannot defeat it.
describe("web_search.execute — the configured provider and the override", () => {
  it("config.provider selects the backend", async () => {
    process.env.TAVILY_API_KEY = "tavily-key";
    writeConfig({ provider: { search: "tavily" } });
    stubProvider(
      (u) => u.includes("api.tavily.com"),
      () =>
        new Response(
          JSON.stringify({ results: [{ title: "T", url: "https://x", content: "snip" }] }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect((r!.details as SearchDetails).backend).toBe("tavily");
  });

  it("per-call override beats the configured provider", async () => {
    process.env.TAVILY_API_KEY = "tavily-key";
    process.env.EXA_API_KEY = "exa-key";
    writeConfig({ provider: "brave" });
    stubProvider(
      (u) => u.includes("api.exa.ai"),
      () =>
        new Response(
          JSON.stringify({ results: [{ title: "T", url: "https://x", text: "snip" }] }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "x", provider: "exa" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect((r!.details as SearchDetails).backend).toBe("exa");
  });

  it("a valid override succeeds even when the bound provider has no key", async () => {
    // The override is the documented per-call escape hatch: it is resolved on
    // its own, so the bound provider's credentials are never consulted.
    process.env.EXA_API_KEY = "exa-key";
    writeConfig({ provider: { search: "tavily" } });
    stubProvider(
      (u) => u.includes("api.exa.ai"),
      () =>
        new Response(
          JSON.stringify({ results: [{ title: "T", url: "https://x", text: "snip" }] }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "x", provider: "exa" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect((r!.details as SearchDetails).backend).toBe("exa");
  });

  it("does not register web_search when the slot names an unknown provider", async () => {
    // A misconfigured slot unregisters its tool instead of failing every call;
    // `/webbox` stays available to fix it.
    process.env.BRAVE_SEARCH_API_KEY = "brave-key";
    writeConfig({ provider: { search: "bogus" } });
    const { captured } = registerAndCapture();
    expect(captured.tools.has("web_search")).toBe(false);
    expect(captured.commands.has("webbox")).toBe(true);
  });
});
