import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { describe, expect, it } from "vitest";

import { getConfigPath } from "#src/config/config.ts";
import type { FetchDetails } from "#src/fetch/content.ts";

import { writeConfig } from "./support/config.ts";
import { type Sent, useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { respondWith, transportCalls } from "./support/transport.ts";

// Provider adapters call the global `fetch`, which msw intercepts. The direct
// `web_fetch` fetch runs on its own undici dispatcher (src/fetch/transport.ts)
// that msw cannot see, so this load gets a page fetcher over stub ports — the
// same seam the test harness uses, no module mocking.
/** The parameter object `web_search` registers, with the fields a test asserts. */
interface SearchParamsSchema {
  properties: { max_results: { minimum: number; maximum: number; default: number } };
}

const { stub } = useProviderServer();

const CONFIG_PATH = getConfigPath();

describe("registerWebTools — registration", () => {
  it("registers web_search + web_fetch tools", async () => {
    const { captured } = await registerAndCapture();
    expect(captured.tools.has("web_search")).toBe(true);
    expect(captured.tools.has("web_fetch")).toBe(true);
  });

  it("gives each load its own interceptor chain and page fetcher", async () => {
    // The chain is a value on the session, not module state: a second load —
    // the `/webbox` save path or another test load — cannot change what the
    // first one consults.
    writeConfig({ interceptors: { github: true } });
    const first = (await registerAndCapture()).chain;
    writeConfig({ interceptors: { github: false } });
    const second = (await registerAndCapture()).chain;

    expect(first.describe().find((entry) => entry.name === "github")?.enabled).toBe(true);
    expect(second.describe().find((entry) => entry.name === "github")?.enabled).toBe(false);
    expect(first.interceptors).toHaveLength(1);
    expect(second.interceptors).toHaveLength(0);
  });

  it("registers /webbox command", async () => {
    const { captured } = await registerAndCapture();
    expect(captured.commands.has("webbox")).toBe(true);
  });

  it("registers only the tools whose slots are enabled", async () => {
    // Only an explicit `null` disables a slot; an omitted field takes its
    // default, so these configs still register the default tools.
    writeConfig({ provider: { fetch: "exa" } });
    expect([...(await registerAndCapture()).captured.tools.keys()]).toEqual([
      "web_search",
      "web_fetch",
    ]);

    writeConfig({ provider: { search: null } });
    const fetchOnly = await registerAndCapture();
    expect([...fetchOnly.captured.tools.keys()]).toEqual(["web_fetch"]);
    expect(fetchOnly.captured.commands.has("webbox")).toBe(true);

    writeConfig({ provider: { fetch: null } });
    const searchOnly = await registerAndCapture();
    expect([...searchOnly.captured.tools.keys()]).toEqual(["web_search"]);
    expect(searchOnly.captured.commands.has("webbox")).toBe(true);
  });

  it("registers neither tool when both slots are disabled, but keeps /webbox", async () => {
    writeConfig({ provider: { search: null, fetch: null } });
    const { captured } = await registerAndCapture();
    expect([...captured.tools.keys()]).toEqual([]);
    expect(captured.commands.has("webbox")).toBe(true);
  });

  it("registers neither tool when a slot names an unknown provider", async () => {
    writeConfig({ provider: { search: "bogus" } });
    const { captured } = await registerAndCapture();
    // The fetch slot still takes its default, so web_fetch is registered.
    expect([...captured.tools.keys()]).toEqual(["web_fetch"]);
    writeConfig({ provider: { search: "bogus", fetch: "bogus" } });
    expect([...(await registerAndCapture()).captured.tools.keys()]).toEqual([]);
  });

  it("registers both tools when a wrong-typed slot drops the whole provider key", async () => {
    // Salvage removes `/provider` (ADR 0002), which reads as "no scoping": the
    // tools come back on their defaults rather than one of them going dark.
    writeConfig({ provider: { search: 123, fetch: "exa" } });
    const { captured } = await registerAndCapture();
    expect([...captured.tools.keys()]).toEqual(["web_search", "web_fetch"]);
  });

  it("registers both tools for a string config, an empty object and no config", async () => {
    for (const config of [{ provider: "exa" }, { provider: {} }, undefined]) {
      if (config) writeConfig(config);
      else rmSync(CONFIG_PATH, { force: true });
      const { captured } = await registerAndCapture();
      expect([...captured.tools.keys()]).toEqual(["web_search", "web_fetch"]);
    }
  });

  it("web_search schema declares min:1, max:10, default:5", async () => {
    const { captured } = await registerAndCapture();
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
      const sent = stub(urlMatcher, () => new Response(buildResponse(), { status: 200 }));
      const { captured } = await registerAndCapture();
      const r = await captured.tools
        .get("web_search")
        ?.execute?.(
          "tc",
          { query: "hello", max_results: 3 },
          undefined,
          undefined,
          createMockCtx(),
        );
      expect(r?.content[0]).toMatchObject({ type: "text" });
      expect(readSentAuth(sent[0], authHeader)).toBe(
        authHeader && BEARER_KEY_PROVIDERS.has(provider) ? "Bearer env-key" : "env-key",
      );
    });

    it(`falls back to config key for ${provider}`, async () => {
      writeConfig({ provider, apiKeys: { [provider]: "config-key" } });
      const sent = stub(urlMatcher, () => new Response(buildResponse(), { status: 200 }));
      const { captured } = await registerAndCapture();
      await captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());
      expect(readSentAuth(sent[0], authHeader)).toBe(
        authHeader && BEARER_KEY_PROVIDERS.has(provider) ? "Bearer config-key" : "config-key",
      );
    });

    it(`throws when no key configured for ${provider}`, async () => {
      writeConfig({ provider });
      const { captured } = await registerAndCapture();
      await expect(
        captured.tools
          .get("web_search")
          ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx()),
      ).rejects.toThrow(new RegExp(`Provider "${provider}" needs an API key`));
    });

    it(`returns no-results envelope for ${provider}`, async () => {
      process.env[envVar] = "k";
      writeConfig({ provider });
      stub(urlMatcher, () => new Response(emptyResponse(), { status: 200 }));
      const { captured } = await registerAndCapture();
      const r = await captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());
      expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
    });

    it(`wraps non-2xx as '${provider} Search API error (status)'`, async () => {
      const label = provider.charAt(0).toUpperCase() + provider.slice(1);
      process.env[envVar] = "k";
      writeConfig({ provider });
      stub(urlMatcher, () => new Response("rate limit", { status: 429 }));
      const { captured } = await registerAndCapture();
      await expect(
        captured.tools
          .get("web_search")
          ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx()),
      ).rejects.toThrow(new RegExp(`${label} Search API error \\(429\\)`));
    });
  },
);

describe("web_fetch.execute — URL validation", () => {
  it("throws on invalid URL", async () => {
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "not a url" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/Invalid URL/);
  });
  it("throws on non-http(s) protocol", async () => {
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "ftp://x.com" }, undefined, undefined, createMockCtx()),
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
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url }, undefined, undefined, createMockCtx()),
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
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "http://127.0.0.1/secret" },
          undefined,
          undefined,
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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("My Page") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Hello") });
  });

  it("throws on non-2xx with HTTP status in message", async () => {
    respondWith(new Response("nope", { status: 404, statusText: "Not Found" }));
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/HTTP 404/);
  });

  it("throws on an unsupported content-type", async () => {
    respondWith(
      new Response("binary", { status: 200, headers: { "content-type": "image/x-unknown" } }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/Unsupported content type/);
  });

  it("saves binary content-type to a temp file and returns its path", async () => {
    const bytes = new Uint8Array([0, 1, 2, 255]);
    respondWith(new Response(bytes, { status: 200, headers: { "content-type": "image/png" } }));
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    const details = r?.details as FetchDetails;
    expect(details.savedPath).toMatch(/content\.png$/);
    expect(readFileSync(details.savedPath!)).toEqual(Buffer.from(bytes));
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining(details.savedPath!) });
    rmSync(dirname(details.savedPath!), { recursive: true, force: true });
  });

  it("returns the body untouched in raw format", async () => {
    respondWith(
      new Response("<p>raw</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "raw" },
        undefined,
        undefined,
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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://ex.com/page", format: "markdown" },
        undefined,
        undefined,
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
    const { captured } = await registerAndCapture();
    await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());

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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect((r!.details as FetchDetails).contentLength).toBe(100);
  });

  it("falls back to defaults when config file is malformed JSON", async () => {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true });
    writeFileSync(CONFIG_PATH, "not valid json {", "utf-8");
    respondWith(
      new Response("<p>hi</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r!.content[0]).toMatchObject({ text: expect.stringContaining("hi") });
  });

  it("decodes numeric HTML entities in text/html bodies", async () => {
    respondWith(
      new Response("<p>&#65;&#66;&#67;</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r!.content[0]).toMatchObject({ text: expect.stringContaining("ABC") });
  });

  it("spills full body to temp file and appends truncation footer when truncated", async () => {
    const fullBody = Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join("\n");
    respondWith(new Response(fullBody, { status: 200, headers: { "content-type": "text/plain" } }));
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://big.com" }, undefined, undefined, createMockCtx());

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
      const { captured } = await registerAndCapture();
      await expect(
        captured.tools
          .get("web_fetch")
          ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx()),
      ).rejects.toThrow(new RegExp(`Provider "${provider}" needs an API key`));
    });

    it(`fetch wraps non-2xx as '${label} Fetch API error (429)'`, async () => {
      process.env[envVar] = "k";
      writeConfig({ provider });
      stub(fetchUrlMatcher, () => new Response("rate limit", { status: 429 }));
      const { captured } = await registerAndCapture();
      await expect(
        captured.tools
          .get("web_fetch")
          ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx()),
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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("ok") });
  });

  it("wraps non-2xx as a generic HTTP error from the page fetcher", async () => {
    process.env[envVar] = "k";
    writeConfig({ provider });
    respondWith(new Response("rate limit", { status: 429 }));
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/HTTP 429/);
  });
});
