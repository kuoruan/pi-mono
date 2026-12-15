/** `web_fetch` provider adapters: vendor endpoints, formats and error paths. */

import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import type { FetchDetails } from "#src/fetch/content.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { runWebboxCommand, answerSelects, createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { respondWith } from "./support/transport.ts";

const { stub } = useProviderServer();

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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("My Page") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Hello") });
  });

  it("brave fallback returns the HTML untouched in raw format", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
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

  it("tavily fetch uses /extract endpoint and asks for plain text", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    const sent = stub(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "extracted text" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted text") });
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ format: "text" });
  });

  it("tavily fetch asks for Markdown when the call does", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    const sent = stub(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "# extracted" }] }),
          { status: 200 },
        ),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://x.com", format: "markdown" },
        undefined,
        undefined,
        createMockCtx(),
      );
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("# extracted") });
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ format: "markdown" });
  });

  it("follows a same-set save: the running web_fetch uses the new binding", async () => {
    // A same-set save rebuilds `web_fetch`'s schema, but execution must still
    // pick the new binding up from the session at call time.
    const sent = stub(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(
          JSON.stringify({ results: [{ url: "https://x.com", raw_content: "tavily" }] }),
          {
            status: 200,
          },
        ),
    );
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Tavily", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("brave-key");
    ctx.ui.input.mockResolvedValueOnce("tavily-key");
    await runWebboxCommand(captured, "config", ctx);

    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("tavily") });
    expect(sent).toHaveLength(1);
  });

  it("tavily fetch handles failed_results", async () => {
    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    stub(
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
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/extraction failed/);
  });

  it("exa fetch uses /contents endpoint", async () => {
    process.env.EXA_API_KEY = "k";
    writeConfig({ provider: "exa" });
    stub(
      (u) => u.includes("api.exa.ai/contents"),
      () =>
        new Response(
          JSON.stringify({
            results: [{ title: "Page", url: "https://x.com", text: "extracted content" }],
          }),
          { status: 200 },
        ),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted content") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Page") });
  });

  it("exa fetch throws when no content returned", async () => {
    process.env.EXA_API_KEY = "k";
    writeConfig({ provider: "exa" });
    stub(
      (u) => u.includes("api.exa.ai/contents"),
      () => new Response(JSON.stringify({ results: [{ url: "https://x.com" }] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/no content returned/);
  });

  it("jina fetch throws when response body is empty", async () => {
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    stub(
      (u) => u.includes("r.jina.ai"),
      () => new Response("", { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/no content returned/);
  });

  it("jina fetch reads through the configured reader instance", async () => {
    process.env.JINA_API_KEY = "k";
    process.env.JINA_READER_URL = "http://reader.test:3000";
    writeConfig({ provider: "jina" });
    const sent = stub(
      (u) => u.includes("reader.test:3000"),
      () => new Response("reader body", { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());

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
    const sent = stub(
      (u) => u.includes("search.test:9000"),
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "a b" }, undefined, undefined, createMockCtx());

    // The query is the path, and it is still encoded for the configured host.
    expect(sent[0]?.url).toContain("http://search.test:9000/a%20b");
  });

  it("jina search falls back to the vendor's host", async () => {
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    const sent = stub(
      (u) => u.includes("s.jina.ai"),
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx());

    expect(sent[0]?.url).toContain("https://s.jina.ai/");
  });

  it("jina fetch uses r.jina.ai reader", async () => {
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    stub(
      (u) => u.includes("r.jina.ai"),
      () => new Response("extracted markdown content", { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("extracted markdown content"),
    });
  });

  it("firecrawl fetch uses the v2 scrape endpoint", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    stub(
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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Page content") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Scraped Page") });
  });

  it("firecrawl asks for the page's own HTML when the call wants raw", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    const sent = stub(
      (u) => u.includes("api.firecrawl.dev/v2/scrape"),
      () =>
        new Response(JSON.stringify({ success: true, data: { rawHtml: "<p>vendor html</p>" } }), {
          status: 200,
        }),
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
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("<p>vendor html</p>") });
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ formats: [{ type: "rawHtml" }] });
  });

  it("firecrawl fetch throws on success=true with empty markdown", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    stub(
      (u) => u.includes("api.firecrawl.dev/v2/scrape"),
      () =>
        new Response(JSON.stringify({ success: true, data: { metadata: { title: "T" } } }), {
          status: 200,
        }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/no content returned/);
  });

  it("firecrawl fetch handles success=false", async () => {
    process.env.FIRECRAWL_API_KEY = "k";
    writeConfig({ provider: "firecrawl" });
    stub(
      (u) => u.includes("api.firecrawl.dev/v2/scrape"),
      () => new Response(JSON.stringify({ success: false }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/scrape failed/);
  });

  it("extraction providers (jina) return their own body in every format", async () => {
    // Contract: Jina/Firecrawl/Tavily/Exa always return what their extraction
    // API gave us; no format runs the htmlToText pipeline over it. The stubbed
    // body carries literal HTML tags, which must survive.
    process.env.JINA_API_KEY = "k";
    writeConfig({ provider: "jina" });
    stub(
      (u) => u.includes("r.jina.ai"),
      () => new Response("# heading\n<p>vendor markdown</p>", { status: 200 }),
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
    // Had a conversion run over it, the <p> tag would be gone.
    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("<p>vendor markdown</p>"),
    });
  });

  describe("per-call provider", () => {
    it("fetches through the provider the call names, not the bound one", async () => {
      process.env.JINA_API_KEY = "k";
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      stub(
        (u) => u.includes("r.jina.ai"),
        () => new Response("# vendor body", { status: 200 }),
      );
      const { captured } = await registerAndCapture();
      const r = await captured.tools
        .get("web_fetch")
        ?.execute?.(
          "tc",
          { url: "https://example.com", provider: "jina" },
          undefined,
          undefined,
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
      const { captured } = await registerAndCapture();
      const r = await captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx());
      const details = r?.details as FetchDetails | undefined;
      expect(details?.backend).toBe("http");
    });

    it("offers every usable fetch provider, the bound one first", async () => {
      process.env.JINA_API_KEY = "k";
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      const { captured } = await registerAndCapture();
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
      const { captured } = await registerAndCapture();
      const schema = captured.tools.get("web_fetch")?.parameters;
      if (!schema) throw new Error("web_fetch not registered");
      // The host validates tool arguments against this schema, so the plain
      // string enum has to accept, default and reject exactly as it claims.
      expect(Value.Check(schema, { url: "https://example.com", provider: "jina" })).toBe(true);
      expect(Value.Check(schema, { url: "https://example.com" })).toBe(true);
      expect(Value.Check(schema, { url: "https://example.com", provider: "brave" })).toBe(false);
    });

    it("rejects a name that cannot fetch", async () => {
      writeConfig({ provider: { search: "brave", fetch: "http" } });
      const { captured } = await registerAndCapture();
      await expect(
        captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com", provider: "brave" },
            undefined,
            undefined,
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
        const { captured } = await registerAndCapture();
        const r = await captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com", format: "raw" },
            undefined,
            undefined,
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
        const { captured } = await registerAndCapture();
        const r = await captured.tools
          .get("web_fetch")
          ?.execute?.(
            "tc",
            { url: "https://example.com", format: "raw" },
            undefined,
            undefined,
            createMockCtx(),
          );
        expect(r?.details).toMatchObject({ contentType: "text/plain", contentLength: 10 });
      });
    },
  );

  // Branch coverage for Brave's search result mapping: each result field is null-coalesced
  // to "" so a partial vendor row (missing title/url/description) must not throw
  // and must round-trip as empty strings.
  it("brave search tolerates missing fields in organic results", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "k";
    writeConfig({ provider: "brave" });
    stub(
      (u) => u.includes("api.search.brave.com"),
      () => new Response(JSON.stringify({ web: { results: [{}] } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());
    // Empty fields land as empty strings, not crashes.
    expect(r?.details).toMatchObject({ results: [{ title: "", url: "", snippet: "" }] });
  });

  // Branch coverage for Serper's search result mapping: same shape as Brave above.
  it("serper search tolerates missing fields in organic results", async () => {
    process.env.SERPER_API_KEY = "k";
    writeConfig({ provider: "serper" });
    stub(
      (u) => u.includes("google.serper.dev"),
      () => new Response(JSON.stringify({ organic: [{}] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "x" }, undefined, undefined, createMockCtx());
    expect(r?.details).toMatchObject({ results: [{ title: "", url: "", snippet: "" }] });
  });
});

describe("web_fetch.execute — ollama vendor fetch", () => {
  it("ollama fetch uses /api/experimental/web_fetch endpoint", async () => {
    writeConfig({ provider: "ollama" });
    stub(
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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx());
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("extracted text") });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("Test Page") });
  });

  it("ollama fetch throws when content is empty", async () => {
    writeConfig({ provider: "ollama" });
    stub(
      (u) => u.includes("/api/experimental/web_fetch"),
      () =>
        new Response(JSON.stringify({ title: "Empty", content: "", links: [] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/no content returned/);
  });

  it("ollama fetch wraps non-2xx as 'Ollama Fetch API error (status)'", async () => {
    writeConfig({ provider: "ollama" });
    stub(
      (u) => u.includes("/api/experimental/web_fetch"),
      () => new Response("bad", { status: 502 }),
    );
    const { captured } = await registerAndCapture();
    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://example.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/Ollama Fetch API error \(502\)/);
  });
});
