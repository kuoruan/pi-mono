import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { Value } from "typebox/value";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getConfigPath } from "#src/config/config.ts";
import { registerWebTools } from "#src/extension.ts";
import type { FetchDetails } from "#src/fetch/content.ts";

import {
  answerSelects,
  createMockCtx,
  createMockPi,
  registerAndCapture,
  type Sent,
  useProviderServer,
  writeConfig,
} from "./support/index.ts";
import {
  createTestPageFetcher,
  resetTransport,
  respondWith,
  transportCalls,
} from "./support/transport.ts";

// Provider adapters call the global `fetch`, which msw intercepts. The direct
// `web_fetch` fetch runs on its own undici dispatcher (src/fetch/transport.ts)
// that msw cannot see, so this load gets a page fetcher over stub ports — the
// same seam an embedder uses, no module mocking.
/** The parameter object `web_search` registers, with the fields a test asserts. */
interface SearchParamsSchema {
  properties: { max_results: { minimum: number; maximum: number; default: number } };
}

const { stub: stubOn } = useProviderServer();

const CONFIG_PATH = getConfigPath();

/**
 * Answers every provider request whose URL satisfies `match`.
 *
 * @param match - URL predicate.
 * @param reply - The response to hand back.
 * @returns The recorded requests.
 */
function stubProvider(match: (url: string) => boolean, reply: () => Response) {
  return stubOn(match, reply);
}

beforeEach(() => {
  resetTransport();
  rmSync(CONFIG_PATH, { force: true });
});

describe("registerWebTools — registration", () => {
  it("registers web_search + web_fetch tools", () => {
    const { captured } = registerAndCapture();
    expect(captured.tools.has("web_search")).toBe(true);
    expect(captured.tools.has("web_fetch")).toBe(true);
  });

  it("gives each load its own interceptor chain and page fetcher", () => {
    // The chain is a value on the session, not module state: a second load —
    // the `/webbox` save path, a test, another embedder — cannot change what the
    // first one consults.
    writeConfig({ interceptors: { github: true } });
    const first = registerAndCapture().chain;
    writeConfig({ interceptors: { github: false } });
    const second = registerAndCapture().chain;

    expect(first.github).not.toBeNull();
    expect(second.github).toBeNull();
    expect(first.interceptors).toHaveLength(1);
    expect(second.interceptors).toHaveLength(0);
  });

  it("registers /webbox command", () => {
    const { captured } = registerAndCapture();
    expect(captured.commands.has("webbox")).toBe(true);
  });

  it("registers only the tools whose slots are enabled", () => {
    // Only an explicit `null` disables a slot; an omitted field takes its
    // default, so these configs still register the default tools.
    writeConfig({ provider: { fetch: "exa" } });
    expect([...registerAndCapture().captured.tools.keys()]).toEqual(["web_search", "web_fetch"]);

    writeConfig({ provider: { search: null } });
    const fetchOnly = registerAndCapture();
    expect([...fetchOnly.captured.tools.keys()]).toEqual(["web_fetch"]);
    expect(fetchOnly.captured.commands.has("webbox")).toBe(true);

    writeConfig({ provider: { fetch: null } });
    const searchOnly = registerAndCapture();
    expect([...searchOnly.captured.tools.keys()]).toEqual(["web_search"]);
    expect(searchOnly.captured.commands.has("webbox")).toBe(true);
  });

  it("registers neither tool when both slots are disabled, but keeps /webbox", () => {
    writeConfig({ provider: { search: null, fetch: null } });
    const { captured } = registerAndCapture();
    expect([...captured.tools.keys()]).toEqual([]);
    expect(captured.commands.has("webbox")).toBe(true);
  });

  it("registers neither tool when a slot names an unknown provider", () => {
    writeConfig({ provider: { search: "bogus" } });
    const { captured } = registerAndCapture();
    // The fetch slot still takes its default, so web_fetch is registered.
    expect([...captured.tools.keys()]).toEqual(["web_fetch"]);
    writeConfig({ provider: { search: "bogus", fetch: "bogus" } });
    expect([...registerAndCapture().captured.tools.keys()]).toEqual([]);
  });

  it("registers both tools when a wrong-typed slot drops the whole provider key", () => {
    // Salvage removes `/provider` (ADR 0002), which reads as "no scoping": the
    // tools come back on their defaults rather than one of them going dark.
    writeConfig({ provider: { search: 123, fetch: "exa" } } as never);
    const { captured } = registerAndCapture();
    expect([...captured.tools.keys()]).toEqual(["web_search", "web_fetch"]);
  });

  it("registers both tools for a string config, an empty object and no config", () => {
    for (const config of [{ provider: "exa" }, { provider: {} }, undefined]) {
      if (config) writeConfig(config);
      else rmSync(CONFIG_PATH, { force: true });
      const { captured } = registerAndCapture();
      expect([...captured.tools.keys()]).toEqual(["web_search", "web_fetch"]);
    }
  });

  it("web_search schema declares min:1, max:10, default:5", () => {
    const { captured } = registerAndCapture();
    const params = captured.tools.get("web_search")?.parameters as unknown as SearchParamsSchema;
    expect(params.properties.max_results).toMatchObject({ minimum: 1, maximum: 10, default: 5 });
  });
});

const PROVIDER_MATRIX = [
  {
    provider: "brave",
    envVar: "BRAVE_SEARCH_API_KEY",
    urlMatcher: (u: string) => u.includes("api.search.brave.com"),
    buildResponse: () =>
      JSON.stringify({
        web: { results: [{ title: "T", url: "https://x", description: "snip" }] },
      }),
    emptyResponse: () => JSON.stringify({ web: { results: [] } }),
    authHeader: "X-Subscription-Token" as string | null,
  },
  {
    provider: "tavily",
    envVar: "TAVILY_API_KEY",
    urlMatcher: (u: string) => u.includes("api.tavily.com"),
    buildResponse: () =>
      JSON.stringify({ results: [{ title: "T", url: "https://x", content: "snip" }] }),
    emptyResponse: () => JSON.stringify({ results: [] }),
    authHeader: null,
  },
  {
    provider: "serper",
    envVar: "SERPER_API_KEY",
    urlMatcher: (u: string) => u.includes("google.serper.dev"),
    buildResponse: () =>
      JSON.stringify({ organic: [{ title: "T", link: "https://x", snippet: "snip" }] }),
    emptyResponse: () => JSON.stringify({ organic: [] }),
    authHeader: "X-API-KEY" as string | null,
  },
  {
    provider: "exa",
    envVar: "EXA_API_KEY",
    urlMatcher: (u: string) => u.includes("api.exa.ai"),
    buildResponse: () =>
      JSON.stringify({ results: [{ title: "T", url: "https://x", text: "snip" }] }),
    emptyResponse: () => JSON.stringify({ results: [] }),
    authHeader: "x-api-key" as string | null,
  },
  {
    provider: "jina",
    envVar: "JINA_API_KEY",
    urlMatcher: (u: string) => u.includes("s.jina.ai"),
    buildResponse: () =>
      JSON.stringify({
        code: 200,
        status: 20000,
        data: [{ title: "T", url: "https://x", description: "snip" }],
      }),
    emptyResponse: () => JSON.stringify({ code: 200, status: 20000, data: [] }),
    authHeader: "Authorization" as string | null,
  },
  {
    provider: "firecrawl",
    envVar: "FIRECRAWL_API_KEY",
    urlMatcher: (u: string) => u.includes("api.firecrawl.dev"),
    buildResponse: () =>
      JSON.stringify({
        success: true,
        data: { web: [{ title: "T", url: "https://x", description: "snip" }] },
      }),
    emptyResponse: () => JSON.stringify({ success: true, data: { web: [] } }),
    authHeader: "Authorization" as string | null,
  },
  {
    provider: "perplexity",
    envVar: "PERPLEXITY_API_KEY",
    urlMatcher: (u: string) => u.includes("api.perplexity.ai"),
    buildResponse: () =>
      JSON.stringify({ results: [{ title: "T", url: "https://x", snippet: "snip" }] }),
    emptyResponse: () => JSON.stringify({ results: [] }),
    authHeader: "Authorization" as string | null,
  },
] as const;

/**
 * The credential each provider actually put on the wire, unchanged: an
 * `Authorization`-style header for the vendors that take one, a JSON `api_key`
 * field for the rest. Jina, Firecrawl and Perplexity carry a `Bearer ` prefix;
 * the callers assert the full value, prefix included.
 *
 * @param sent - The recorded request
 * @param authHeader - Header name the provider authenticates with, or `null`
 * @returns The header value, or the JSON-body key when no header is used
 */
function readSentAuth(sent: Sent | undefined, authHeader: string | null): string | undefined {
  if (!sent) return undefined;
  if (!authHeader) return JSON.parse(sent.body).api_key as string;
  return sent.headers.get(authHeader) ?? undefined;
}

/** Providers that send the key as `Authorization: Bearer <key>`. */
const BEARER_KEY_PROVIDERS = new Set(["jina", "firecrawl", "perplexity", "kagi", "linkup"]);

describe.each(PROVIDER_MATRIX)(
  "web_search.execute — $provider",
  ({ provider, envVar, urlMatcher, buildResponse, emptyResponse, authHeader }) => {
    it(`uses env key for ${provider}`, async () => {
      process.env[envVar] = "env-key";
      writeConfig({ provider });
      const sent = stubProvider(urlMatcher, () => new Response(buildResponse(), { status: 200 }));
      const { captured } = registerAndCapture();
      const r = await captured.tools
        .get("web_search")
        ?.execute?.(
          "tc",
          { query: "hello", max_results: 3 },
          undefined as never,
          undefined as never,
          createMockCtx(),
        );
      expect(r?.content[0]).toMatchObject({ type: "text" });
      expect(readSentAuth(sent[0], authHeader)).toBe(
        authHeader && BEARER_KEY_PROVIDERS.has(provider) ? "Bearer env-key" : "env-key",
      );
    });

    it(`falls back to config key for ${provider}`, async () => {
      writeConfig({ provider, apiKeys: { [provider]: "config-key" } });
      const sent = stubProvider(urlMatcher, () => new Response(buildResponse(), { status: 200 }));
      const { captured } = registerAndCapture();
      await captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
      expect(readSentAuth(sent[0], authHeader)).toBe(
        authHeader && BEARER_KEY_PROVIDERS.has(provider) ? "Bearer config-key" : "config-key",
      );
    });

    it(`throws when no key configured for ${provider}`, async () => {
      writeConfig({ provider });
      const { captured } = registerAndCapture();
      await expect(
        captured.tools
          .get("web_search")
          ?.execute?.(
            "tc",
            { query: "x" },
            undefined as never,
            undefined as never,
            createMockCtx(),
          ),
      ).rejects.toThrow(new RegExp(`Provider "${provider}" needs an API key`));
    });

    it(`returns no-results envelope for ${provider}`, async () => {
      process.env[envVar] = "k";
      writeConfig({ provider });
      stubProvider(urlMatcher, () => new Response(emptyResponse(), { status: 200 }));
      const { captured } = registerAndCapture();
      const r = await captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
      expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
    });

    it(`wraps non-2xx as '${provider} Search API error (status)'`, async () => {
      const label = provider.charAt(0).toUpperCase() + provider.slice(1);
      process.env[envVar] = "k";
      writeConfig({ provider });
      stubProvider(urlMatcher, () => new Response("rate limit", { status: 429 }));
      const { captured } = registerAndCapture();
      await expect(
        captured.tools
          .get("web_search")
          ?.execute?.(
            "tc",
            { query: "x" },
            undefined as never,
            undefined as never,
            createMockCtx(),
          ),
      ).rejects.toThrow(new RegExp(`${label} Search API error \\(429\\)`));
    });
  },
);

describe("web_fetch.execute — URL validation", () => {
  it("throws on invalid URL", async () => {
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "not a url" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Invalid URL/);
  });
  it("throws on non-http(s) protocol", async () => {
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "ftp://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Unsupported URL protocol/);
  });

  it.each([
    "http://localhost/",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://192.168.1.1/",
    "http://172.16.0.1/",
    "http://[::1]/",
  ])("refuses private/loopback host %s", async (url) => {
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/non-public/);
  });

  // The previous it.each covers web_search, whose default provider is
  // DuckDuckGo; this web_fetch guard runs before any provider is resolved.
  // SearXNG is structurally interesting because its baseUrl is allowed to point
  // at loopback (self-hosted) — that exemption must NOT leak to web_fetch,
  // which retrieves arbitrary URLs returned by search. The guard sits in
  // parseAndAssertHttpUrl *before* the provider is consulted, so it should
  // still fire when the active provider is searxng.
  it("refuses private/loopback host when active provider is searxng", async () => {
    writeConfig({ provider: "searxng", baseUrls: { searxng: "http://localhost:8080" } });
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "http://127.0.0.1/secret" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/non-public/);
  });
});

describe("web_fetch.execute — happy path", () => {
  it("strips HTML and extracts title for text/html", async () => {
    respondWith(
      new Response("<html><head><title>My Page</title></head><body><p>Hello</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://example.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("My Page") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Hello") });
  });

  it("throws on non-2xx with HTTP status in message", async () => {
    respondWith(new Response("nope", { status: 404, statusText: "Not Found" }));
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/HTTP 404/);
  });

  it("throws on binary content-type", async () => {
    respondWith(new Response("binary", { status: 200, headers: { "content-type": "image/png" } }));
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Unsupported content type/);
  });

  it("returns the body untouched in raw format", async () => {
    respondWith(
      new Response("<p>raw</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "raw" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("<p>raw</p>") });
  });

  it("converts the page to Markdown for format: markdown", async () => {
    respondWith(
      new Response('<html><body><h1>Hi</h1><p><a href="/x">link</a></p></body></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://ex.com/page", format: "markdown" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("# Hi") });
    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("[link](https://ex.com/x)"),
    });
  });

  it("sends UA + Accept headers over the pinned transport", async () => {
    respondWith(
      new Response("<p>x</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const { captured } = registerAndCapture();
    await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    const call = transportCalls[0];
    expect(call?.headers["User-Agent"]).toMatch(/pi-webbox/);
    expect(call?.headers.Accept).toContain("text/html");
    // The connection is bound to the address the guard validated.
    expect(call?.addresses).toEqual(["93.184.216.34"]);
  });

  it("coerces content-length to numeric details.contentLength", async () => {
    respondWith(
      new Response("x".repeat(100), {
        status: 200,
        headers: { "content-type": "text/plain", "content-length": "100" },
      }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect((r!.details as FetchDetails).contentLength).toBe(100);
  });

  it("falls back to defaults when config file is malformed JSON", async () => {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true });
    writeFileSync(CONFIG_PATH, "not valid json {", "utf-8");
    respondWith(
      new Response("<p>hi</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r!.content[0]).toMatchObject({ text: expect.stringContaining("hi") });
  });

  it("decodes numeric HTML entities in text/html bodies", async () => {
    respondWith(
      new Response("<p>&#65;&#66;&#67;</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r!.content[0]).toMatchObject({ text: expect.stringContaining("ABC") });
  });

  it("spills full body to temp file and appends truncation footer when truncated", async () => {
    const fullBody = Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join("\n");
    respondWith(new Response(fullBody, { status: 200, headers: { "content-type": "text/plain" } }));
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://big.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    const [first] = r!.content;
    const text = first && "text" in first ? first.text : "";
    expect(text).toContain("Content truncated:");
    expect(text).toContain("Full content saved to:");

    const details = r!.details as FetchDetails;
    expect(details.truncation?.truncated).toBe(true);
    expect(details.truncation?.totalLines).toBe(3000);
    expect(details.fullOutputPath).toBeDefined();
    try {
      expect(readFileSync(details.fullOutputPath as string, "utf-8")).toBe(fullBody);
    } finally {
      rmSync(dirname(details.fullOutputPath as string), { recursive: true, force: true });
    }
  });
});

// Extraction providers — those with native fetch endpoints. Each entry drives
// the per-provider error-path assertions below: no-key throw + labeled non-2xx.
// Search-only providers (Brave, DuckDuckGo, Perplexity, SearXNG, MiniMax) have
// no fetch() of their own; their fallback path is asserted once in the
// "$provider hands the URL to the page fetcher" block.
const FETCH_ERROR_MATRIX: ReadonlyArray<{
  provider: string;
  envVar: string;
  fetchUrlMatcher: (u: string) => boolean;
  label: string;
}> = [
  {
    provider: "tavily",
    envVar: "TAVILY_API_KEY",
    fetchUrlMatcher: (u) => u.includes("api.tavily.com/extract"),
    label: "Tavily",
  },
  {
    provider: "exa",
    envVar: "EXA_API_KEY",
    fetchUrlMatcher: (u) => u.includes("api.exa.ai/contents"),
    label: "Exa",
  },
  {
    provider: "jina",
    envVar: "JINA_API_KEY",
    fetchUrlMatcher: (u) => u.includes("r.jina.ai"),
    label: "Jina",
  },
  {
    provider: "firecrawl",
    envVar: "FIRECRAWL_API_KEY",
    fetchUrlMatcher: (u) => u.includes("api.firecrawl.dev/v2/scrape"),
    label: "Firecrawl",
  },
  {
    provider: "youcom",
    envVar: "YOUCOM_API_KEY",
    fetchUrlMatcher: (u) => u.includes("ydc-index.io/v1/contents"),
    label: "You.com",
  },
  {
    provider: "serper",
    envVar: "SERPER_API_KEY",
    fetchUrlMatcher: (u) => u.includes("scrape.serper.dev"),
    label: "Serper",
  },
  {
    provider: "kagi",
    envVar: "KAGI_API_KEY",
    fetchUrlMatcher: (u) => u.includes("kagi.com/api/v1/extract"),
    label: "Kagi",
  },
  {
    provider: "parallel",
    envVar: "PARALLEL_API_KEY",
    fetchUrlMatcher: (u) => u.includes("api.parallel.ai/v1/extract"),
    label: "Parallel",
  },
  {
    provider: "linkup",
    envVar: "LINKUP_API_KEY",
    fetchUrlMatcher: (u) => u.includes("api.linkup.so/v1/fetch"),
    label: "Linkup",
  },
];

describe.each(FETCH_ERROR_MATRIX)(
  "web_fetch.execute — $provider error paths",
  ({ provider, envVar, fetchUrlMatcher, label }) => {
    it(`fetch throws when no key configured for ${provider}`, async () => {
      writeConfig({ provider });
      const { captured } = registerAndCapture();
      await expect(
        captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com" },
            undefined as never,
            undefined as never,
            createMockCtx(),
          ),
      ).rejects.toThrow(new RegExp(`Provider "${provider}" needs an API key`));
    });

    it(`fetch wraps non-2xx as '${label} Fetch API error (429)'`, async () => {
      process.env[envVar] = "k";
      writeConfig({ provider });
      stubProvider(fetchUrlMatcher, () => new Response("rate limit", { status: 429 }));
      const { captured } = registerAndCapture();
      await expect(
        captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com" },
            undefined as never,
            undefined as never,
            createMockCtx(),
          ),
      ).rejects.toThrow(new RegExp(`${label} Fetch API error \\(429\\)`));
    });
  },
);

// Brave and Perplexity are search-only; the orchestrator falls through to the
// page fetcher. The dispatch is provider-agnostic — one assertion per behavior
// is enough.
describe.each([
  { provider: "brave", envVar: "BRAVE_SEARCH_API_KEY" },
  { provider: "perplexity", envVar: "PERPLEXITY_API_KEY" },
])("web_fetch.execute — $provider hands the URL to the page fetcher", ({ provider, envVar }) => {
  it("does not throw on missing key (raw HTTP doesn't authenticate to the target)", async () => {
    writeConfig({ provider });
    respondWith(
      new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://example.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("ok") });
  });

  it("wraps non-2xx as a generic HTTP error from the page fetcher", async () => {
    process.env[envVar] = "k";
    writeConfig({ provider });
    respondWith(new Response("rate limit", { status: 429 }));
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/HTTP 429/);
  });
});

describe("web_fetch.execute — provider fetch", () => {
  it("brave falls back to the page fetcher and strips HTML / extracts title", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    respondWith(
      new Response("<html><head><title>My Page</title></head><body><p>Hello</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://example.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("My Page") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Hello") });
  });

  it("brave fallback returns the HTML untouched in raw format", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    respondWith(
      new Response("<p>raw</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "raw" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("<p>raw</p>") });
  });

  it("tavily fetch uses /extract endpoint and asks for plain text", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    const sent = stubProvider(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "extracted text" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted text") });
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ format: "text" });
  });

  it("tavily fetch asks for Markdown when the call does", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    const sent = stubProvider(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "# extracted" }] }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "markdown" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("# extracted") });
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ format: "markdown" });
  });

  it("follows a same-set save: the running web_fetch uses the new binding", async () => {
    // `web_fetch` has no provider enum, so a same-set save does not rebuild it —
    // it has to pick the new binding up from the session at call time.
    const sent = stubProvider(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "tavily" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Tavily", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("brave-key");
    ctx.ui.input.mockResolvedValueOnce("tavily-key");
    await captured.commands.get("webbox")?.handler("config", ctx as never);

    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("tavily") });
    expect(sent).toHaveLength(1);
  });

  it("tavily fetch handles failed_results", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    stubProvider(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({
            results: [],
            failed_results: [{ url: "https://x.com", error: "timeout" }],
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/extraction failed/);
  });

  it("exa fetch uses /contents endpoint", async () => {
    process.env.EXA_API_KEY = "k";
    writeConfig({ provider: "exa" });
    stubProvider(
      (u) => u.includes("api.exa.ai/contents"),
      () =>
        new Response(
          JSON.stringify({
            results: [{ title: "Page", url: "https://x.com", text: "extracted content" }],
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted content") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Page") });
  });

  it("exa fetch throws when no content returned", async () => {
    process.env.EXA_API_KEY = "k";
    writeConfig({ provider: "exa" });
    stubProvider(
      (u) => u.includes("api.exa.ai/contents"),
      () => new Response(JSON.stringify({ results: [{ url: "https://x.com" }] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/no content returned/);
  });

  it("jina fetch throws when response body is empty", async () => {
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    stubProvider(
      (u) => u.includes("r.jina.ai"),
      () => new Response("", { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/no content returned/);
  });

  it("jina fetch reads through the configured reader instance", async () => {
    process.env.JINA_API_KEY = "k";
    process.env.JINA_READER_URL = "http://reader.test:3000";
    writeConfig({ provider: "jina" });
    const sent = stubProvider(
      (u) => u.includes("reader.test:3000"),
      () => new Response("reader body", { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    // The reader takes the target URL as its path, so the base URL is the root.
    expect(sent[0]?.url).toBe("http://reader.test:3000/https://x.com");
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("reader body") });
  });

  it("jina search reads through its own configured endpoint", async () => {
    process.env.JINA_API_KEY = "k";
    // Both halves are configured: each call reads the one its tool declares.
    process.env.JINA_READER_URL = "http://reader.test:3000";
    writeConfig({
      provider: "jina",
      baseUrls: { jina: { search: "http://search.test:9000" } },
    });
    const sent = stubProvider(
      (u) => u.includes("search.test:9000"),
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "a b" }, undefined as never, undefined as never, createMockCtx());

    // The query is the path, and it is still encoded for the configured host.
    expect(sent[0]?.url).toContain("http://search.test:9000/a%20b");
  });

  it("jina search falls back to the vendor's host", async () => {
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    const sent = stubProvider(
      (u) => u.includes("s.jina.ai"),
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined as never, undefined as never, createMockCtx());

    expect(sent[0]?.url).toContain("https://s.jina.ai/");
  });

  it("jina fetch uses r.jina.ai reader", async () => {
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    stubProvider(
      (u) => u.includes("r.jina.ai"),
      () => new Response("extracted markdown content", { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("extracted markdown content"),
    });
  });

  it("firecrawl fetch uses the v2 scrape endpoint", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    stubProvider(
      (u) => u.includes("api.firecrawl.dev/v2/scrape"),
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { markdown: "# Title\nPage content", metadata: { title: "Scraped Page" } },
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Page content") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Scraped Page") });
  });

  it("firecrawl asks for the page's own HTML when the call wants raw", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    const sent = stubProvider(
      (u) => u.includes("api.firecrawl.dev/v2/scrape"),
      () =>
        new Response(JSON.stringify({ success: true, data: { rawHtml: "<p>vendor html</p>" } }), {
          status: 200,
        }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "raw" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("<p>vendor html</p>") });
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ formats: [{ type: "rawHtml" }] });
  });

  it("firecrawl fetch throws on success=true with empty markdown", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    stubProvider(
      (u) => u.includes("api.firecrawl.dev/v2/scrape"),
      () =>
        new Response(JSON.stringify({ success: true, data: { metadata: { title: "T" } } }), {
          status: 200,
        }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/no content returned/);
  });

  it("firecrawl fetch handles success=false", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    stubProvider(
      (u) => u.includes("api.firecrawl.dev/v2/scrape"),
      () => new Response(JSON.stringify({ success: false }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/scrape failed/);
  });

  it("extraction providers (jina) return their own body in every format", async () => {
    // Contract: Jina/Firecrawl/Tavily/Exa always return what their extraction
    // API gave us; no format runs the htmlToText pipeline over it. The stubbed
    // body carries literal HTML tags, which must survive.
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    stubProvider(
      (u) => u.includes("r.jina.ai"),
      () => new Response("# heading\n<p>vendor markdown</p>", { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "raw" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    // Had a conversion run over it, the <p> tag would be gone.
    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("<p>vendor markdown</p>"),
    });
  });

  describe("per-call provider", () => {
    it("fetches through the provider the call names, not the bound one", async () => {
      process.env.JINA_API_KEY = "k";
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      stubProvider(
        (u) => u.includes("r.jina.ai"),
        () => new Response("# vendor body", { status: 200 }),
      );
      const { captured } = registerAndCapture();
      const r = await captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com", provider: "jina" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        );
      expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("# vendor body") });
      const details = r?.details as FetchDetails | undefined;
      expect(details?.backend).toBe("jina");
    });

    it("records the bound provider in the details", async () => {
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      respondWith(
        new Response("plain body", { status: 200, headers: { "content-type": "text/plain" } }),
      );
      const { captured } = registerAndCapture();
      const r = await captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        );
      const details = r?.details as FetchDetails | undefined;
      expect(details?.backend).toBe("http");
    });

    it("offers every usable fetch provider, the bound one first", async () => {
      process.env.JINA_API_KEY = "k";
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      const { captured } = registerAndCapture();
      const schema = captured.tools.get("web_fetch")?.parameters as unknown as {
        properties: { provider: { enum: string[] } };
      };
      // `ollama` declares a default URL and an optional key, so it counts as
      // usable without any setup — the same rule the search enum follows.
      expect(schema.properties.provider.enum).toEqual(["http", "jina", "ollama"]);
    });

    it("validates the enum the way the host does: listed, omitted, unlisted", async () => {
      process.env.JINA_API_KEY = "k";
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      const { captured } = registerAndCapture();
      const schema = captured.tools.get("web_fetch")?.parameters as never;
      // The host validates tool arguments against this schema, so the plain
      // string enum has to accept, default and reject exactly as it claims.
      expect(Value.Check(schema, { url: "https://example.com", provider: "jina" })).toBe(true);
      expect(Value.Check(schema, { url: "https://example.com" })).toBe(true);
      expect(Value.Check(schema, { url: "https://example.com", provider: "brave" })).toBe(false);
    });

    it("rejects a name that cannot fetch", async () => {
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      const { captured } = registerAndCapture();
      await expect(
        captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com", provider: "brave" },
            undefined as never,
            undefined as never,
            createMockCtx(),
          ),
      ).rejects.toThrow('Unknown web_fetch provider: "brave"');
    });
  });

  // Header fallbacks on the built-in page fetcher after a search-only provider
  // falls back: the ?? "" content-type fallback, the "" -> undefined contentType
  // collapse, and the undefined contentLength path when the response omits the header.
  describe.each([{ provider: "brave", envVar: "BRAVE_SEARCH_API_KEY" }])(
    "$provider falls back to the page fetcher — header fallbacks",
    ({ provider, envVar }) => {
      it("returns undefined contentType/contentLength when headers are absent", async () => {
        process.env[envVar] = "k";
        writeConfig({ provider });
        // Blob with empty type stops Response from auto-deriving a content-type,
        // so res.headers.get("content-type") returns null. content-length is
        // likewise omitted unless we set it.
        respondWith(new Response(new Blob(["plain body"], { type: "" }), { status: 200 }));
        const { captured } = registerAndCapture();
        const r = await captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com", format: "raw" },
            undefined as never,
            undefined as never,
            createMockCtx(),
          );
        // toMatchObject treats `undefined` as "key absent or undefined", so use
        // hasOwnProperty + direct equality to assert both.
        const details = r?.details as Record<string, unknown> | undefined;
        expect(details?.contentType).toBeUndefined();
        expect(details?.contentLength).toBeUndefined();
      });

      it("parses Number(contentLength) when the header is present", async () => {
        process.env[envVar] = "k";
        writeConfig({ provider });
        respondWith(
          new Response("plain body", {
            status: 200,
            headers: { "content-type": "text/plain", "content-length": "10" },
          }),
        );
        const { captured } = registerAndCapture();
        const r = await captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com", format: "raw" },
            undefined as never,
            undefined as never,
            createMockCtx(),
          );
        expect(r?.details).toMatchObject({ contentType: "text/plain", contentLength: 10 });
      });
    },
  );

  // Branch coverage for normalizeBraveResults: each result field is null-coalesced
  // to "" so a partial vendor row (missing title/url/description) must not throw
  // and must round-trip as empty strings.
  it("brave search tolerates missing fields in organic results", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [{}] } }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    // Empty fields land as empty strings, not crashes.
    expect(r?.details).toMatchObject({ results: [{ title: "", url: "", snippet: "" }] });
  });

  // Branch coverage for normalizeSerperResults: same shape as Brave above.
  it("serper search tolerates missing fields in organic results", async () => {
    process.env.SERPER_API_KEY = "k";
    writeConfig({ provider: "serper" });
    stubProvider(
      (u) => u.includes("google.serper.dev"),
      () => new Response(JSON.stringify({ organic: [{}] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined as never, undefined as never, createMockCtx());
    expect(r?.details).toMatchObject({ results: [{ title: "", url: "", snippet: "" }] });
  });
});

describe("web_fetch.execute — ollama vendor fetch", () => {
  it("ollama fetch uses /api/experimental/web_fetch endpoint", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      (u) => u.includes("/api/experimental/web_fetch"),
      () =>
        new Response(
          JSON.stringify({
            title: "Test Page",
            content: "extracted text",
            links: ["https://example.com"],
          }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://example.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted text") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Test Page") });
  });

  it("ollama fetch throws when content is empty", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      (u) => u.includes("/api/experimental/web_fetch"),
      () =>
        new Response(JSON.stringify({ title: "Empty", content: "", links: [] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/no content returned/);
  });

  it("ollama fetch wraps non-2xx as 'Ollama Fetch API error (status)'", async () => {
    writeConfig({ provider: "ollama" });
    stubProvider(
      (u) => u.includes("/api/experimental/web_fetch"),
      () => new Response("bad", { status: 502 }),
    );
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Ollama Fetch API error \(502\)/);
  });
});

describe("web_fetch.execute — interceptor before provider credentials", () => {
  it("answers from a matched interceptor even when the fetch provider has no key", async () => {
    // The interceptor's first refusal must not depend on whether the provider
    // could have run: resolving it happens only after the chain declines.
    writeConfig({ provider: { fetch: "tavily" }, interceptors: { github: true } });
    // The vendor endpoint is stubbed so a second, credential-driven call would
    // be visible: there must be none.
    const sent = stubProvider(
      () => true,
      () => new Response("unexpected provider request", { status: 500 }),
    );
    const { captured, chain } = registerAndCapture();
    const interceptor = chain.github;
    if (!interceptor) throw new Error("expected the github interceptor to be active");
    const intercept = vi
      .spyOn(interceptor, "intercept")
      .mockResolvedValue({ text: "# answered by an interceptor" });

    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/blob/main/file.ts" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("answered by an interceptor"),
    });
    expect(intercept).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    intercept.mockRestore();
  });

  it("reports the missing key only when the interceptor declines, with no request sent", async () => {
    writeConfig({ provider: { fetch: "tavily" }, interceptors: { github: true } });
    const sent = stubProvider(
      () => true,
      () => new Response("unexpected provider request", { status: 500 }),
    );
    const { captured, chain } = registerAndCapture();
    const interceptor = chain.github;
    if (!interceptor) throw new Error("expected the github interceptor to be active");
    const intercept = vi.spyOn(interceptor, "intercept").mockResolvedValue(null);

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com/page.html" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow('Provider "tavily" needs an API key');

    expect(intercept).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    intercept.mockRestore();
  });
});

describe("web_fetch.execute — github intercept", () => {
  it("default OFF: github.com URLs go straight to active provider (no interceptor registered)", async () => {
    // No opt-in and no config, so the chain is empty: the provider fetches a
    // github.com URL like any other.
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    respondWith(
      new Response("<html><body>plain github page</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { pi, captured } = createMockPi();
    registerWebTools(pi, { pageFetcher: createTestPageFetcher() }); // no opt-in → off
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/blob/main/file.ts" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("plain github page") });
  });

  it("user config wins: { interceptors: { github: false } } overrides consumer opt-in", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", interceptors: { github: false } });
    respondWith(
      new Response("<html><body>plain github page</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { pi, captured } = createMockPi();
    registerWebTools(pi, {
      interceptors: { github: true },
      pageFetcher: createTestPageFetcher(),
    });
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/blob/main/file.ts" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("plain github page") });
  });

  it("falls back to provider.fetch when parseGitHubUrl returns null (non-code github URL)", async () => {
    // Even with the interceptor enabled, github.com/owner/repo/issues lands
    // in NON_CODE_SEGMENTS, so intercept() returns null and the chain falls
    // through to the active provider's fetch.
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", interceptors: { github: true } });
    respondWith(
      new Response("<html><body>GitHub Issues page</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://github.com/owner/repo/issues" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ type: "text" });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("GitHub Issues page") });
  });

  it("does not intercept non-GitHub URLs — active provider handles them", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", interceptors: { github: true } });
    respondWith(
      new Response("<html><body>Not GitHub</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://example.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ type: "text" });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Not GitHub") });
  });

  it("SSRF guard fires before github.com hostname check — refuses private/loopback addresses", async () => {
    // Confirms parseAndAssertHttpUrl() runs first; private IPs cannot sneak
    // through by having a github.com-shaped path segment.
    writeConfig({ interceptors: { github: true } });
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "http://192.168.1.1/owner/repo/blob/main/file.ts" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/non-public/i);
  });
});

describe("web_fetch.execute — the fetch slot", () => {
  it("runs the configured fetch provider's native extraction", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: { fetch: "tavily" } });
    stubProvider(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "extracted text" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted text") });
  });

  it("throws for a fetch provider it cannot build (no silent fallback)", async () => {
    // The slot names a provider that declares a key nobody supplied, so the
    // adapter cannot be built and the generic path must not silently take over.
    writeConfig({ provider: { fetch: "tavily" } });
    const { captured } = registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(
      'Provider "tavily" needs an API key (set TAVILY_API_KEY). Run /webbox config to configure it.',
    );
  });
});

// The order of the resolution steps inside web_fetch.execute is
// load-bearing and invisible from any single helper: URL guard first, then the
// interceptor chain gets a chance to answer, and only when it declines is the
// active provider resolved and constructed. Pinned here so a later refactor
// cannot reorder them silently.
describe("web_fetch.execute — resolution order", () => {
  it("rejects a bad URL before the provider is constructed", async () => {
    // No key is set for the configured provider, so seeing the URL error first
    // proves the URL guard runs before the provider is resolved.
    writeConfig({ provider: { fetch: "tavily" } });
    const sent = stubProvider(
      () => true,
      () => new Response("unexpected request", { status: 500 }),
    );
    const { captured } = registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "ftp://example.com/file.txt" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow(/Unsupported URL protocol: ftp:/);
    expect(sent).toHaveLength(0);
  });

  it("reports a fetch provider it cannot build, before sending any request", async () => {
    // The chain resolves the provider only once an interceptor has declined
    // (see fetch-content.test.ts); a missing declared key fails there, and
    // nothing has been sent.
    writeConfig({ provider: { fetch: "tavily" } });
    const sent = stubProvider(
      () => true,
      () => new Response("unexpected request", { status: 500 }),
    );
    const { captured } = registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com/page.html" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow("needs an API key (set TAVILY_API_KEY)");
    expect(sent).toHaveLength(0);
  });
});

// status is a display surface, not a validation surface: a bogus env pin is
// reported honestly and only fails when a tool actually executes.

describe("custom request headers", () => {
  it("sends a provider's api header with its own request", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { "X-Integration": "acme" } } } });
    const sent = stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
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
    const sent = stubProvider(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(JSON.stringify({ results: [{ url: "https://x.com", raw_content: "x" }] }), {
          status: 200,
        }),
    );
    const { captured } = registerAndCapture();

    await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    // Case-insensitively one value: the configured spelling wins.
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer proxy-token");
  });

  it("drops a header that would rewrite the request's own framing", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { Host: "elsewhere.test" } } } });
    const sent = stubProvider(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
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

    expect(sent[0]?.headers.get("host")).not.toBe("elsewhere.test");
  });

  it("sends target headers only to the origin they were configured for", async () => {
    writeConfig({
      provider: { fetch: "http" },
      headers: { http: { target: { "https://ex.com": { "X-Target": "1" } } } },
    });
    const { captured } = registerAndCapture();

    respondWith(
      new Response("<p>a</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://ex.com/page" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(transportCalls[0]?.headers["X-Target"]).toBe("1");

    respondWith(
      new Response("<p>b</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://other.test/page" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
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
    const { captured } = registerAndCapture();

    respondWith(
      new Response("<p>a</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://ex.com/page" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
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
    const { captured } = registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });

    await captured.commands.get("webbox")?.handler("status", ctx as never);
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
    const { captured } = registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });

    await captured.commands.get("webbox")?.handler("status", ctx as never);
    const report = String(ctx.ui.notify.mock.calls[0]?.[0] ?? "");

    // `http` has no connection, so this line exists because of its headers.
    expect(report).toContain("http: headers 1 target origin, 1 dropped");
  });

  it("reports header counts in status, never a value", async () => {
    writeConfig({
      provider: "tavily",
      headers: { tavily: { api: { "X-Secret": "s3cret-value" } } },
    });
    const { captured } = registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });

    await captured.commands.get("webbox")?.handler("status", ctx as never);
    const report = String(ctx.ui.notify.mock.calls[0]?.[0] ?? "");

    expect(report).toContain("headers 1 api");
    expect(report).not.toContain("s3cret-value");
  });
});

describe("api headers across redirects", () => {
  it("keeps them on a same-origin redirect", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { "X-Integration": "acme" } } } });
    stubProvider(
      (u) => u.includes("api.search.brave.com/res/v1/web/search"),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://api.search.brave.com/res/v1/web/search-moved" },
        }),
    );
    const moved = stubProvider(
      (u) => u.includes("web/search-moved"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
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

    expect(moved[0]?.headers.get("x-integration")).toBe("acme");
  });

  it("drops them at the first cross-origin hop, and never restores them", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave", headers: { brave: { api: { "X-Integration": "acme" } } } });
    stubProvider(
      (u) => u.includes("api.search.brave.com/res/v1/web/search"),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://mirror.test/search-moved" },
        }),
    );
    const mirror = stubProvider(
      (u) => u.includes("mirror.test/search-moved"),
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://api.search.brave.com/res/v1/web/search-final" },
        }),
    );
    const final = stubProvider(
      (u) => u.includes("web/search-final"),
      () => new Response(JSON.stringify({ web: { results: [] } }), { status: 200 }),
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
    const first = stubProvider(
      (u) => u.includes("s.jina.ai"),
      () =>
        new Response(null, { status: 302, headers: { location: "https://mirror.test/search" } }),
    );
    const mirror = stubProvider(
      (u) => u.includes("mirror.test/search"),
      () => new Response(JSON.stringify({ code: 200, status: 20000, data: [] }), { status: 200 }),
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

    // In place on the endpoint's own origin...
    expect(first[0]?.headers.get("authorization")).toBe("Bearer k");
    expect(first[0]?.headers.get("x-integration")).toBe("acme");
    // ...and gone once the chain leaves it.
    expect(mirror[0]?.headers.get("authorization")).toBeNull();
    expect(mirror[0]?.headers.get("x-integration")).toBeNull();
  });
});

/**
 * The JSON body a recorded request sent.
 *
 * @param sent - The recorded request.
 * @returns Its parsed body, or an empty object.
 */
function bodyOf(sent: Sent | undefined): Record<string, unknown> {
  return JSON.parse(sent?.body ?? "{}");
}

/**
 * The `formats` array a recorded scrape call sent.
 *
 * @param sent - The recorded request.
 * @returns Its parsed `formats` value.
 */
function formatsSent(sent: Sent | undefined): unknown {
  return bodyOf(sent).formats;
}

describe("fastcrw — the request each format makes", () => {
  it.each([
    { format: "text" as const, asks: "plainText", field: "plainText", type: "text/plain" },
    { format: "markdown" as const, asks: "markdown", field: "markdown", type: "text/markdown" },
    { format: "raw" as const, asks: "rawHtml", field: "rawHtml", type: "text/html" },
  ])("asks for $asks and reports its own content type", async ({ format, asks, field, type }) => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    const sent = stubProvider(
      (u) => u.includes("api.fastcrw.com/v1/scrape"),
      () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { [field]: "vendor body", metadata: { title: "T" } },
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    expect(formatsSent(sent[0])).toEqual([asks]);
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer k");
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("vendor body") });
    expect(r?.details).toMatchObject({ contentType: type, title: "T" });
  });

  it("reads the hosted flat rows and the self-hosted nested ones", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });

    for (const data of [
      [{ title: "T", url: "https://x", snippet: "flat" }],
      { results: [{ title: "T", url: "https://x", snippet: "nested" }] },
    ]) {
      stubProvider(
        (u) => u.includes("api.fastcrw.com/v1/search"),
        () => new Response(JSON.stringify({ success: true, data }), { status: 200 }),
      );
      const { captured } = registerAndCapture();
      const r = await captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "q" }, undefined as never, undefined as never, createMockCtx());
      expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("https://x") });
    }
  });

  it("asks for a key before calling the hosted default", async () => {
    delete process.env.FASTCRW_API_KEY;
    delete process.env.CRW_API_KEY;
    writeConfig({ provider: "fastcrw" });
    const { captured } = registerAndCapture();

    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "q" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow(/Provider "fastcrw" needs an API key/);
  });

  it("names itself when the API rejects the call", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    stubProvider(
      (u) => u.includes("api.fastcrw.com/v1/search"),
      () => new Response("rate limit", { status: 429 }),
    );
    const { captured } = registerAndCapture();

    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "q" }, undefined as never, undefined as never, createMockCtx()),
    ).rejects.toThrow("FastCRW Search API error (429)");
  });

  it("reports a scrape the vendor flagged as failed", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    stubProvider(
      (u) => u.includes("api.fastcrw.com/v1/scrape"),
      () => new Response(JSON.stringify({ success: false, error: "anti_bot" }), { status: 200 }),
    );
    const { captured } = registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow("FastCRW Fetch API error: anti_bot");
  });
});

describe("kagi — extract failures land on the page, not the status", () => {
  it("reports a page the vendor could not read", async () => {
    process.env.KAGI_API_KEY = "k";
    writeConfig({ provider: "kagi" });
    stubProvider(
      (u) => u.includes("kagi.com/api/v1/extract"),
      () =>
        new Response(
          JSON.stringify({ data: [{ url: "https://x.com", error: "extract.invalid_url" }] }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow("Kagi Fetch API error: extract.invalid_url");
  });
});

describe("parallel — the request each capability makes", () => {
  it("searches with search_queries and the result count in advanced_settings", async () => {
    process.env.PARALLEL_API_KEY = "k";
    writeConfig({ provider: "parallel" });
    const sent = stubProvider(
      (u) => u.includes("api.parallel.ai/v1/search"),
      () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const { captured } = registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "q", max_results: 7 },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    // `max_results` at the top level is a 422; it belongs in advanced_settings.
    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({
      search_queries: ["q"],
      advanced_settings: { max_results: 7 },
    });
    expect(sent[0]?.headers.get("x-api-key")).toBe("k");
  });

  it("extracts full content and reports a page that could not be read", async () => {
    process.env.PARALLEL_API_KEY = "k";
    writeConfig({ provider: "parallel" });
    const sent = stubProvider(
      (u) => u.includes("api.parallel.ai/v1/extract"),
      () =>
        new Response(
          JSON.stringify({
            results: [],
            errors: [{ url: "https://x.com", error_type: "fetch_error", content: "blocked" }],
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://x.com" },
          undefined as never,
          undefined as never,
          createMockCtx(),
        ),
    ).rejects.toThrow("Parallel Fetch API error: blocked");
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({
      urls: ["https://x.com"],
      advanced_settings: { full_content: true },
    });
  });
});

describe("linkup — its own rows and its raw mode", () => {
  it("keeps the page rows and drops the image ones", async () => {
    process.env.LINKUP_API_KEY = "k";
    writeConfig({ provider: "linkup" });
    stubProvider(
      (u) => u.includes("api.linkup.so/v1/search"),
      () =>
        new Response(
          JSON.stringify({
            results: [
              { type: "text", name: "Page", url: "https://page.example", content: "body" },
              { type: "image", name: "Picture", url: "https://img.example/a.png" },
            ],
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();

    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined as never, undefined as never, createMockCtx());

    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("https://page.example") });
    expect(r?.content[0]).toMatchObject({ text: expect.not.stringContaining("img.example") });
  });

  it("asks for the raw content only when the call wants it, and reports its type", async () => {
    process.env.LINKUP_API_KEY = "k";
    writeConfig({ provider: "linkup" });
    const sent = stubProvider(
      (u) => u.includes("api.linkup.so/v1/fetch"),
      () =>
        new Response(
          JSON.stringify({
            markdown: "# Page",
            rawContent: "<p>vendor html</p>",
            contentType: "html",
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();

    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "raw" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({
      url: "https://x.com",
      includeRawContent: true,
    });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("<p>vendor html</p>") });
    expect(r?.details).toMatchObject({ contentType: "text/html" });
  });
});

describe("serper — the scrape API it approximates with", () => {
  it("renders Markdown only when the call asks for it", async () => {
    process.env.SERPER_API_KEY = "k";
    writeConfig({ provider: "serper" });
    const sent = stubProvider(
      (u) => u.includes("scrape.serper.dev"),
      () =>
        new Response(
          JSON.stringify({
            text: "plain body",
            markdown: "## Title",
            metadata: { title: "T" },
            credits: 2,
          }),
          { status: 200 },
        ),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "markdown" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    expect(bodyOf(sent[0])).toEqual({ url: "https://x.com", includeMarkdown: true });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("## Title") });
    expect(r?.details).toMatchObject({ contentType: "text/markdown", title: "T" });
  });

  it("answers raw with the page text, its least processed form", async () => {
    process.env.SERPER_API_KEY = "k";
    writeConfig({ provider: "serper" });
    const sent = stubProvider(
      (u) => u.includes("scrape.serper.dev"),
      () => new Response(JSON.stringify({ text: "plain body" }), { status: 200 }),
    );
    const { captured } = registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "raw" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );

    // `includeMarkdown` is left out entirely rather than sent as false.
    expect(bodyOf(sent[0])).toEqual({ url: "https://x.com" });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("plain body") });
    expect(r?.details).toMatchObject({ contentType: "text/plain" });
  });
});
