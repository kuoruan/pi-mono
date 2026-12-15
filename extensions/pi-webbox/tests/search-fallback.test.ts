import { HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import type { BatchSearchDetails, SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import { type Sent, useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { resultText } from "./support/tool-result.ts";

const { stub } = useProviderServer();

function searchTool(captured: Awaited<ReturnType<typeof registerAndCapture>>["captured"]) {
  return captured.tools.get("web_search");
}

beforeEach(() => {
  delete process.env.BRAVE_SEARCH_API_KEY;
  delete process.env.EXA_API_KEY;
});

function setKeys() {
  process.env.BRAVE_SEARCH_API_KEY = "brave-key";
  process.env.EXA_API_KEY = "exa-key";
}

function stubBrave(handler: (query: string) => Response): Sent[] {
  let sent: Sent[] = [];
  sent = stub(
    (url) => url.includes("api.search.brave.com"),
    () => {
      const last = sent[sent.length - 1]?.url ?? "";
      return handler(new URL(last).searchParams.get("q") ?? "");
    },
  );
  return sent;
}

function stubExa(handler: (query: string) => Response): Sent[] {
  let sent: Sent[] = [];
  sent = stub(
    (url) => url.includes("api.exa.ai/search"),
    () => {
      const last = sent[sent.length - 1]?.body ?? "{}";
      const body = JSON.parse(last) as { query?: string };
      return handler(body.query ?? "");
    },
  );
  return sent;
}

function braveResults(query: string) {
  return HttpResponse.json({
    web: {
      results: [{ title: `brave ${query}`, url: "https://brave.example/", description: "b" }],
    },
  });
}

function exaResults(query: string) {
  return HttpResponse.json({
    results: [{ title: `exa ${query}`, url: "https://exa.example/", text: "e" }],
  });
}

describe("web_search provider-chain fallback", () => {
  it("uses the primary provider and records attempts without fallback", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "exa"] } });
    const braveSent = stubBrave(braveResults);
    const exaSent = stubExa(exaResults);
    const { captured } = await registerAndCapture();
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { query: "pi" },
      undefined,
      undefined,
      createMockCtx(),
    );
    const details = result?.details as SearchDetails;
    expect(details.backend).toBe("brave");
    expect(details.fallbackUsed).toBe(false);
    expect(details.attempts).toEqual([
      { provider: "brave", outcome: "success", externalRequest: true },
    ]);
    expect(resultText(result)).not.toContain("Search fallback");
    expect(braveSent).toHaveLength(1);
    expect(exaSent).toHaveLength(0);
  });

  it("falls back automatically on a retryable HTTP failure", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "exa"] } });
    const braveSent = stubBrave(() => new Response("quota exceeded", { status: 429 }));
    const exaSent = stubExa(exaResults);
    const { captured } = await registerAndCapture();
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { query: "pi" },
      undefined,
      undefined,
      createMockCtx(),
    );
    const details = result?.details as SearchDetails;
    expect(details.backend).toBe("exa");
    expect(details.fallbackUsed).toBe(true);
    expect(details.attempts).toEqual([
      expect.objectContaining({
        provider: "brave",
        outcome: "failure",
        category: "retryable-http",
        externalRequest: true,
      }),
      expect.objectContaining({ provider: "exa", outcome: "success" }),
    ]);
    expect(resultText(result)).toContain("**Search fallback:**");
    expect(resultText(result)).toContain("exa pi");
    expect(braveSent).toHaveLength(1);
    expect(exaSent).toHaveLength(1);
  });

  it("does not fall back on an empty result set", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "exa"] } });
    stubBrave(() => HttpResponse.json({ web: { results: [] } }));
    const exaSent = stubExa(exaResults);
    const { captured } = await registerAndCapture();
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { query: "none" },
      undefined,
      undefined,
      createMockCtx(),
    );
    const details = result?.details as SearchDetails;
    expect(details.backend).toBe("brave");
    expect(details.fallbackUsed).toBe(false);
    expect(resultText(result)).toContain('No results found for "none".');
    expect(exaSent).toHaveLength(0);
  });

  it("summarizes all providers when every attempt fails", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "exa"] } });
    stubBrave(() => new Response("down", { status: 503 }));
    stubExa(() => new Response("down", { status: 503 }));
    const { captured } = await registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.("tc", { query: "pi" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(
      /All search providers failed for "pi".*brave \(retryable-http\).*exa \(retryable-http\)/s,
    );
  });

  it("does not fall back on a non-retryable HTTP status", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "exa"] } });
    stubBrave(() => new Response("unauthorized", { status: 401 }));
    const exaSent = stubExa(exaResults);
    const { captured } = await registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.("tc", { query: "pi" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/Brave Search API error \(401\)/);
    expect(exaSent).toHaveLength(0);
  });

  it("bypasses the chain when a provider is named explicitly", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "exa"] } });
    stubBrave(() => new Response("quota exceeded", { status: 429 }));
    const exaSent = stubExa(exaResults);
    const { captured } = await registerAndCapture();
    await expect(
      searchTool(captured)?.execute?.(
        "tc",
        { query: "pi", provider: "brave" },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/Brave Search API error \(429\)/);
    expect(exaSent).toHaveLength(0);
  });

  it("refuses filters unsupported by any provider in the chain before any request", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "duckduckgo"] } });
    const braveSent = stubBrave(braveResults);
    const { captured } = await registerAndCapture();
    const error = await searchTool(captured)
      ?.execute?.("tc", { query: "pi", recency: "week" }, undefined, undefined, createMockCtx())
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ category: "invalid-request" });
    expect((error as Error).message).toMatch(
      /Provider "duckduckgo" does not support recency filtering/,
    );
    expect(braveSent).toHaveLength(0);
  });

  it("records per-query backends and attempts in a batch", async () => {
    setKeys();
    writeConfig({ provider: { search: ["brave", "exa"] } });
    stubBrave((query) =>
      query === "second" ? new Response("quota exceeded", { status: 429 }) : braveResults(query),
    );
    const exaSent = stubExa(exaResults);
    const { captured } = await registerAndCapture();
    const result = await searchTool(captured)?.execute?.(
      "tc",
      { queries: ["first", "second"] },
      undefined,
      undefined,
      createMockCtx(),
    );
    const details = result?.details as BatchSearchDetails;
    expect(details.backend).toBeUndefined();
    expect(details.queries.map((entry) => entry.backend)).toEqual(["brave", "exa"]);
    expect(details.queries[0]).toMatchObject({ fallbackUsed: false });
    expect(details.queries[1]).toMatchObject({
      fallbackUsed: true,
      attempts: [
        expect.objectContaining({ provider: "brave", outcome: "failure" }),
        expect.objectContaining({ provider: "exa", outcome: "success" }),
      ],
    });
    expect(resultText(result)).toContain("**Search fallback:**");
    expect(resultText(result)).toContain("exa second");
    expect(exaSent).toHaveLength(1);
  });

  it("does not fall back when SearXNG rejects with a non-retryable status", async () => {
    process.env.EXA_API_KEY = "exa-key";
    writeConfig({ provider: { search: ["searxng", "exa"] } });
    stub(
      (url) => url.includes("format=json"),
      () => new Response("forbidden", { status: 403 }),
    );
    const exaSent = stubExa(exaResults);
    const { captured } = await registerAndCapture();

    await expect(
      searchTool(captured)?.execute?.("tc", { query: "pi" }, undefined, undefined, createMockCtx()),
    ).rejects.toThrow(/SearXNG Search API error \(403\)/);
    expect(exaSent).toHaveLength(0);
  });
});
