import { beforeEach, describe, expect, it } from "vitest";

import { type BatchFetchDetails, type FetchItemFailure } from "#src/tools/web-fetch.ts";

import { createMockCtx, registerAndCapture, resultText } from "./support/index.ts";
import { resetTransport, respondWith, transportCalls } from "./support/transport.ts";

beforeEach(() => {
  resetTransport();
});

function reply(call: { url: string }) {
  return call.url.includes("bad.example")
    ? new Response("missing", { status: 404, statusText: "Not Found" })
    : new Response("<p>Good page body</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
}

async function callFetch(args: Record<string, unknown>) {
  const { captured } = registerAndCapture();
  return captured.tools
    .get("web_fetch")
    ?.execute?.("tc", args, undefined as never, undefined as never, createMockCtx());
}

describe("web_fetch batch urls", () => {
  it("fetches multiple URLs and preserves input order", async () => {
    respondWith(
      (call) =>
        call.url.includes("a.example")
          ? new Response("<p>Alpha page body</p>", {
              status: 200,
              headers: { "content-type": "text/html" },
            })
          : new Response("<p>Beta page body</p>", {
              status: 200,
              headers: { "content-type": "text/html" },
            }),
      (call) =>
        call.url.includes("a.example")
          ? new Response("<p>Alpha page body</p>", {
              status: 200,
              headers: { "content-type": "text/html" },
            })
          : new Response("<p>Beta page body</p>", {
              status: 200,
              headers: { "content-type": "text/html" },
            }),
    );
    const r = await callFetch({
      urls: ["https://b.example/page", "https://a.example/page"],
    });
    const details = r?.details as BatchFetchDetails;
    expect(details.batch).toBe(true);
    expect(details.successCount).toBe(2);
    expect(details.failureCount).toBe(0);
    expect(details.items.map((item) => item.url)).toEqual([
      "https://b.example/page",
      "https://a.example/page",
    ]);
    expect(details.items.every((item) => item.ok)).toBe(true);
    const text = resultText(r);
    expect(text).toContain("Beta page body");
    expect(text).toContain("Alpha page body");
    expect(text.indexOf("Beta page body")).toBeLessThan(text.indexOf("Alpha page body"));
    expect(transportCalls).toHaveLength(2);
  });

  it("keeps partial failures in the ordered result", async () => {
    respondWith(reply, reply);
    const r = await callFetch({
      urls: ["https://bad.example/x", "https://good.example/x"],
    });
    const details = r?.details as BatchFetchDetails;
    expect(details.successCount).toBe(1);
    expect(details.failureCount).toBe(1);
    expect(details.items[0]).toMatchObject({ ok: false, url: "https://bad.example/x" });
    expect((details.items[0] as FetchItemFailure).error).toContain("HTTP 404");
    expect(details.items[1]).toMatchObject({ ok: true, url: "https://good.example/x" });
    const text = resultText(r);
    expect(text).toContain("**Fetch failed:** https://bad.example/x");
    expect(text).toContain("Good page body");
  });

  it("deduplicates URLs before fetching", async () => {
    respondWith(
      new Response("<p>Once</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const r = await callFetch({
      urls: ["https://same.example/", "https://same.example/", " https://same.example/ "],
    });
    const details = r?.details as BatchFetchDetails;
    expect(details.items).toHaveLength(1);
    expect(transportCalls).toHaveLength(1);
  });

  it("rejects url and urls together, empty batches and oversized batches", async () => {
    await expect(
      callFetch({ url: "https://a.example", urls: ["https://b.example"] }),
    ).rejects.toThrow(/either url or urls/);
    await expect(callFetch({ urls: [] })).rejects.toThrow(/at least one URL/);
    await expect(
      callFetch({ urls: Array.from({ length: 11 }, (_, i) => `https://e${i}.example`) }),
    ).rejects.toThrow(/at most 10 URLs/);
  });
});
