import { describe, expect, it } from "vitest";

import type { FetchDetails } from "#src/fetch/content.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { resultText } from "./support/tool-result.ts";
import { respondWith, transportCalls } from "./support/transport.ts";

const { stub } = useProviderServer();

function stubJina() {
  return stub(
    (url) => url.includes("r.jina.ai"),
    () =>
      new Response("Fallback provider content", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
  );
}

async function fetchUrl(args: Record<string, unknown>) {
  const { captured } = await registerAndCapture();
  return captured.tools
    .get("web_fetch")
    ?.execute?.("tc", args, undefined, undefined, createMockCtx());
}

function detailsOf(result: Awaited<ReturnType<typeof fetchUrl>>): FetchDetails {
  return (result as { details: FetchDetails }).details;
}

describe("web_fetch provider-chain fallback", () => {
  it("falls back on short HTML extraction and reports attempts", async () => {
    writeConfig({
      provider: { fetch: ["http", "jina"] },
      apiKeys: { jina: "jina-key" },
    });
    const sent = stubJina();
    respondWith(
      new Response("<p>tiny</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const r = await fetchUrl({ url: "https://example.com/page" });
    const details = detailsOf(r);
    expect(details.fallbackUsed).toBe(true);
    expect(details.backend).toBe("jina");
    expect(details.attempts).toEqual([
      expect.objectContaining({
        provider: "http",
        outcome: "failure",
        category: "content-quality",
        externalRequest: true,
      }),
      expect.objectContaining({ provider: "jina", outcome: "success" }),
    ]);
    expect(resultText(r)).toContain("**Fetch fallback:**");
    expect(resultText(r)).toContain("Fallback provider content");
    expect(sent).toHaveLength(1);
    expect(transportCalls).toHaveLength(1);
  });

  it("falls back on retryable HTTP failures and summarizes when all fail", async () => {
    writeConfig({
      provider: { fetch: ["http", "jina"] },
      apiKeys: { jina: "jina-key" },
    });
    stub(
      (url) => url.includes("r.jina.ai"),
      () => new Response("upstream down", { status: 503 }),
    );
    respondWith(new Response("nope", { status: 500 }));
    await expect(fetchUrl({ url: "https://example.com/page" })).rejects.toThrow(
      /All fetch providers failed.*http \(retryable-http\).*jina \(retryable-http\)/s,
    );
  });

  it("does not fall back on a non-retryable HTTP status", async () => {
    writeConfig({
      provider: { fetch: ["http", "jina"] },
      apiKeys: { jina: "jina-key" },
    });
    const sent = stubJina();
    respondWith(new Response("not found", { status: 404 }));
    await expect(fetchUrl({ url: "https://example.com/page" })).rejects.toThrow(/HTTP 404/);
    expect(sent).toHaveLength(0);
  });

  it("does not fall back when provider is named explicitly", async () => {
    writeConfig({
      provider: { fetch: ["http", "jina"] },
      apiKeys: { jina: "jina-key" },
    });
    const sent = stubJina();
    respondWith(
      new Response("<p>tiny</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const r = await fetchUrl({ url: "https://example.com/page", provider: "http" });
    expect(resultText(r)).toContain("tiny");
    expect(detailsOf(r).fallbackUsed).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it("does not fall back after a guard refusal", async () => {
    writeConfig({
      provider: { fetch: ["http", "jina"] },
      apiKeys: { jina: "jina-key" },
    });
    const sent = stubJina();
    await expect(fetchUrl({ url: "http://127.0.0.1/secret" })).rejects.toThrow(/non-public/);
    expect(sent).toHaveLength(0);
  });

  it("refuses an invalid configured chain before registering the tool", async () => {
    writeConfig({ provider: { fetch: ["http", "bogus"] } });
    const { captured } = await registerAndCapture();
    expect(captured.tools.has("web_fetch")).toBe(false);
    expect(transportCalls).toHaveLength(0);
  });

  it("keeps default behavior unchanged without a configured chain", async () => {
    const sent = stubJina();
    respondWith(
      new Response("<p>tiny</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const r = await fetchUrl({ url: "https://example.com/page" });
    const details = detailsOf(r);
    expect(details.fallbackUsed).toBeUndefined();
    expect(details.attempts).toBeUndefined();
    expect(sent).toHaveLength(0);
  });
});
