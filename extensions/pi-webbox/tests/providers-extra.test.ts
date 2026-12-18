/** Extra provider adapters: Fastcrw, Kagi, Parallel, Linkup and Serper. */

import { describe, expect, it } from "vitest";

import type { SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import { type Sent, useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";

const { stub } = useProviderServer();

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
    const sent = stub(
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
    const { captured } = await registerAndCapture();
    const r = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { url: "https://x.com", format }, undefined, undefined, createMockCtx());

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
      stub(
        (u) => u.includes("api.fastcrw.com/v1/search"),
        () => new Response(JSON.stringify({ success: true, data }), { status: 200 }),
      );
      const { captured } = await registerAndCapture();
      const r = await captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx());
      expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("https://x") });
    }
  });

  it("asks for a key before calling the hosted default", async () => {
    delete process.env.FASTCRW_API_KEY;
    delete process.env.CRW_API_KEY;
    writeConfig({ provider: "fastcrw" });
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/Provider "fastcrw" needs an API key/);
  });

  it("names itself when the API rejects the call", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    stub(
      (u) => u.includes("api.fastcrw.com/v1/search"),
      () => new Response("rate limit", { status: 429 }),
    );
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow("FastCRW Search API error (429)");
  });

  it("reports a scrape the vendor flagged as failed", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    stub(
      (u) => u.includes("api.fastcrw.com/v1/scrape"),
      () => new Response(JSON.stringify({ success: false, error: "anti_bot" }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow("FastCRW Fetch API error: anti_bot");
  });

  it("reports a search the vendor flagged as failed and caps its error text", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    const longError = `${"x".repeat(300)}TAIL`;
    stub(
      (u) => u.includes("api.fastcrw.com/v1/search"),
      () => new Response(JSON.stringify({ success: false, error: longError }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    const error = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx())
      .catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(`FastCRW Search API error: ${"x".repeat(300)}…`);
  });

  it("uses the fallback when the vendor error field is not a string", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    stub(
      (u) => u.includes("api.fastcrw.com/v1/search"),
      () => new Response(JSON.stringify({ success: false, error: { code: 1 } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_search")
        ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow("FastCRW Search API error: search failed");
  });

  it("treats a missing success flag on fetch as failure", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    stub(
      (u) => u.includes("api.fastcrw.com/v1/scrape"),
      () => new Response(JSON.stringify({ data: { markdown: "body" } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow("FastCRW Fetch API error: scrape failed");
  });

  it("accepts search responses that omit the success field", async () => {
    process.env.FASTCRW_API_KEY = "k";
    writeConfig({ provider: "fastcrw" });
    stub(
      (u) => u.includes("api.fastcrw.com/v1/search"),
      () =>
        new Response(JSON.stringify({ data: [{ title: "T", url: "https://x", snippet: "s" }] }), {
          status: 200,
        }),
    );
    const { captured } = await registerAndCapture();

    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx());
    expect((r!.details as SearchDetails).results).toEqual([
      { title: "T", url: "https://x", snippet: "s" },
    ]);
  });
});

describe("search vendor failure envelopes", () => {
  it("falls back when Firecrawl returns success=false with HTTP 200", async () => {
    process.env.FIRECRAWL_API_KEY = "firecrawl-key";
    process.env.TAVILY_API_KEY = "tavily-key";
    writeConfig({ provider: { search: ["firecrawl", "tavily"] } });
    stub(
      (u) => u.includes("api.firecrawl.dev/v2/search"),
      () => new Response(JSON.stringify({ success: false, error: "blocked" }), { status: 200 }),
    );
    const tavily = stub(
      (u) => u.includes("api.tavily.com/search"),
      () =>
        new Response(
          JSON.stringify({
            results: [{ title: "Tavily", url: "https://tavily.example", content: "ok" }],
          }),
          { status: 200 },
        ),
    );
    const { captured } = await registerAndCapture();

    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx());
    const details = r?.details as SearchDetails;
    expect(details.backend).toBe("tavily");
    expect(details.fallbackUsed).toBe(true);
    expect(tavily).toHaveLength(1);
  });

  it("survives non-array and null row envelopes from Linkup, Parallel and Tavily", async () => {
    process.env.LINKUP_API_KEY = "k";
    writeConfig({ provider: "linkup" });
    stub(
      (u) => u.includes("api.linkup.so/v1/search"),
      () => new Response(JSON.stringify({ results: { bad: true } }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();
    const linkup = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx());
    expect((linkup!.details as SearchDetails).resultCount).toBe(0);

    process.env.PARALLEL_API_KEY = "k";
    writeConfig({ provider: "parallel" });
    stub(
      (u) => u.includes("api.parallel.ai/v1/search"),
      () =>
        new Response(
          JSON.stringify({
            results: [{ title: "T", url: "https://x", excerpts: "not-an-array" }, null],
          }),
          { status: 200 },
        ),
    );
    const { captured: parallelCaptured } = await registerAndCapture();
    const parallel = await parallelCaptured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx());
    expect((parallel!.details as SearchDetails).results).toEqual([
      { title: "T", url: "https://x", snippet: "" },
    ]);

    process.env.TAVILY_API_KEY = "k";
    writeConfig({ provider: "tavily" });
    stub(
      (u) => u.includes("api.tavily.com/extract"),
      () =>
        new Response(JSON.stringify({ results: { bad: true }, failed_results: "nope" }), {
          status: 200,
        }),
    );
    const { captured: tavilyCaptured } = await registerAndCapture();
    await expect(
      tavilyCaptured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/no content returned/);
  });
});

describe("kagi — extract failures land on the page, not the status", () => {
  it("reports a page the vendor could not read", async () => {
    process.env.KAGI_API_KEY = "k";
    writeConfig({ provider: "kagi" });
    stub(
      (u) => u.includes("kagi.com/api/v1/extract"),
      () =>
        new Response(
          JSON.stringify({ data: [{ url: "https://x.com", error: "extract.invalid_url" }] }),
          { status: 200 },
        ),
    );
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow("Kagi Fetch API error: extract.invalid_url");
  });
});

describe("parallel — the request each capability makes", () => {
  it("searches with search_queries and the result count in advanced_settings", async () => {
    process.env.PARALLEL_API_KEY = "k";
    writeConfig({ provider: "parallel" });
    const sent = stub(
      (u) => u.includes("api.parallel.ai/v1/search"),
      () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const { captured } = await registerAndCapture();

    await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q", max_results: 7 }, undefined, undefined, createMockCtx());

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
    const sent = stub(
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
    const { captured } = await registerAndCapture();

    await expect(
      captured.tools
        .get("web_fetch")
        ?.execute?.("tc", { url: "https://x.com" }, undefined, undefined, createMockCtx()),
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
    stub(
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
    const { captured } = await registerAndCapture();

    const r = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q" }, undefined, undefined, createMockCtx());

    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("https://page.example") });
    expect(r?.content[0]).toMatchObject({ text: expect.not.stringContaining("img.example") });
  });

  it("asks for the raw content only when the call wants it, and reports its type", async () => {
    process.env.LINKUP_API_KEY = "k";
    writeConfig({ provider: "linkup" });
    const sent = stub(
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
    const sent = stub(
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

    expect(bodyOf(sent[0])).toEqual({ url: "https://x.com", includeMarkdown: true });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("## Title") });
    expect(r?.details).toMatchObject({ contentType: "text/markdown", title: "T" });
  });

  it("answers raw with the page text, its least processed form", async () => {
    process.env.SERPER_API_KEY = "k";
    writeConfig({ provider: "serper" });
    const sent = stub(
      (u) => u.includes("scrape.serper.dev"),
      () => new Response(JSON.stringify({ text: "plain body" }), { status: 200 }),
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

    // `includeMarkdown` is left out entirely rather than sent as false.
    expect(bodyOf(sent[0])).toEqual({ url: "https://x.com" });
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("plain body") });
    expect(r?.details).toMatchObject({ contentType: "text/plain" });
  });
});
