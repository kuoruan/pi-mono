/** Tavily's native multi-URL Extract path and its URL-keyed mapping. */

import { describe, expect, it } from "vitest";

import { createFetchCallContext } from "#src/catalog/context.ts";
import type { FetchFormat } from "#src/catalog/types.ts";
import { TAVILY_PROVIDER_META } from "#src/providers/tavily.ts";
import { FetchError } from "#src/support/errors.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { resultText } from "./support/tool-result.ts";
import { createTestPageFetcher } from "./support/transport.ts";

const { stub } = useProviderServer();

function provider() {
  const operation = TAVILY_PROVIDER_META.fetch;
  return {
    runMany: (urls: readonly string[], options: { format: FetchFormat }) =>
      operation.runMany(
        urls,
        createFetchCallContext({
          creds: { apiKey: "tavily-key" },
          runtime: { pageFetcher: createTestPageFetcher() },
          format: options.format,
        }),
      ),
  };
}

function categoryOf(outcome: { ok: boolean; error?: unknown } | undefined): string | undefined {
  if (!outcome) return undefined;
  if (outcome.ok) return "ok";
  return outcome.error instanceof FetchError ? outcome.error.category : "not-fetch-error";
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Tavily Extract — native batch", () => {
  it("declares its verified batch limit on the fetch operation", () => {
    expect(TAVILY_PROVIDER_META.fetch.maxBatch).toBe(20);
  });

  it("sends a batch call's URLs in one /extract request and keeps input order", async () => {
    process.env.TAVILY_API_KEY = "tavily-key";
    writeConfig({ provider: { fetch: "tavily" } });
    const sent = stub(
      (url) => url.includes("api.tavily.com/extract"),
      () =>
        json({
          results: [
            { url: "https://c.test/page", raw_content: "gamma body" },
            { url: "https://a.test/page", raw_content: "alpha body" },
          ],
          failed_results: [{ url: "https://b.test/page", error: "timed out" }],
        }),
    );
    const { captured } = await registerAndCapture();
    const urls = ["https://a.test/page", "https://b.test/page", "https://c.test/page"];
    const result = await captured.tools
      .get("web_fetch")
      ?.execute?.("tc", { urls }, undefined, undefined, createMockCtx());

    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({
      urls,
      format: "text",
    });
    const details = result?.details as {
      batch: true;
      successCount: number;
      failureCount: number;
      items: Array<{ ok: boolean; url: string; error?: string }>;
    };
    expect(details.successCount).toBe(2);
    expect(details.failureCount).toBe(1);
    expect(details.items.map((item) => item.url)).toEqual(urls);
    expect(details.items.map((item) => item.ok)).toEqual([true, false, true]);
    expect(details.items[1]?.error).toContain("extraction failed");
    const text = resultText(result);
    expect(text).toContain("alpha body");
    expect(text).toContain("gamma body");
  });

  it("asks Tavily for Markdown once for the whole chunk", async () => {
    const sent = stub(
      (url) => url.includes("api.tavily.com/extract"),
      () =>
        json({
          results: [
            { url: "https://a.test/", raw_content: "# A" },
            { url: "https://b.test/", raw_content: "# B" },
          ],
        }),
    );
    const outcomes = await provider().runMany(["https://a.test/", "https://b.test/"], {
      format: "markdown",
    });

    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({
      urls: ["https://a.test/", "https://b.test/"],
      format: "markdown",
    });
    expect(outcomes.map((outcome) => (outcome.ok ? outcome.response.contentType : null))).toEqual([
      "text/markdown",
      "text/markdown",
    ]);
  });

  it("maps missing, duplicated and conflicting rows only onto their own URLs", async () => {
    stub(
      (url) => url.includes("api.tavily.com/extract"),
      () =>
        json({
          results: [
            { url: "https://a.test/", raw_content: "A body" },
            { url: "https://b.test/", raw_content: "B first" },
            { url: "https://b.test/", raw_content: "B second" },
            { url: "https://c.test/", raw_content: "conflict success" },
            { url: "https://redirect.test/final", raw_content: "not an alias" },
          ],
          failed_results: [{ url: "https://c.test/", error: "conflict failure" }],
        }),
    );
    const urls = [
      "https://a.test/",
      "https://b.test/",
      "https://c.test/",
      "https://missing.test/",
      "https://redirect.test/start",
    ];
    const outcomes = await provider().runMany(urls, { format: "text" });

    expect(outcomes.map((outcome) => outcome.url)).toEqual(urls);
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, false, false, false, false]);
    const [, duplicate, conflict, missing, redirect] = outcomes;
    expect(duplicate && !duplicate.ok && String(duplicate.error)).toContain("conflicting");
    expect(conflict && !conflict.ok && String(conflict.error)).toContain("conflicting");
    expect(missing && !missing.ok && String(missing.error)).toContain("no content returned");
    expect(redirect && !redirect.ok && String(redirect.error)).toContain("no content returned");
  });

  it("excludes invalid URLs before the vendor request and keeps their outcomes", async () => {
    const sent = stub(
      (url) => url.includes("api.tavily.com/extract"),
      () => json({ results: [{ url: "https://valid.test/", raw_content: "valid body" }] }),
    );
    const outcomes = await provider().runMany(["not a url", "https://valid.test/"], {
      format: "text",
    });

    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]?.body ?? "{}")).toEqual({
      urls: ["https://valid.test/"],
      format: "text",
    });
    expect(outcomes).toHaveLength(2);
    expect(outcomes.map(categoryOf)).toEqual(["invalid-request", "ok"]);
  });

  it("makes no request when every URL is invalid", async () => {
    const sent = stub(
      () => true,
      () => json({ results: [] }),
    );
    const outcomes = await provider().runMany(["not a url", "ftp://files.test/"], {
      format: "text",
    });

    expect(sent).toHaveLength(0);
    expect(outcomes).toHaveLength(2);
    expect(
      outcomes.every(
        (outcome) =>
          !outcome.ok &&
          outcome.error instanceof FetchError &&
          outcome.error.category === "invalid-request",
      ),
    ).toBe(true);
  });

  it("maps a failure of the sent subset to those URLs and still returns excluded outcomes", async () => {
    stub(
      (url) => url.includes("api.tavily.com/extract"),
      () => new Response("upstream down", { status: 503 }),
    );
    const outcomes = await provider().runMany(["not a url", "https://valid.test/"], {
      format: "text",
    });

    expect(outcomes).toHaveLength(2);
    expect(outcomes.map(categoryOf)).toEqual(["invalid-request", "retryable-http"]);
  });

  it("still rejects when every requested URL was sent and the vendor call fails", async () => {
    stub(
      (url) => url.includes("api.tavily.com/extract"),
      () => new Response("upstream down", { status: 503 }),
    );
    await expect(
      provider().runMany(["https://a.test/", "https://b.test/"], { format: "text" }),
    ).rejects.toMatchObject({ category: "retryable-http" });
  });
});
