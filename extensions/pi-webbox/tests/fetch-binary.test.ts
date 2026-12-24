import { readFileSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveMaxDownloadSize } from "#src/config/fetch-limits.ts";
import type { FetchDetails } from "#src/fetch/content.ts";
import { formatByteSize, parseByteSize } from "#src/support/bytes.ts";
import type { BatchFetchDetails } from "#src/tools/web-fetch.ts";

import { writeConfig } from "./support/config.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { resultText } from "./support/tool-result.ts";
import { respondWith, transportCalls } from "./support/transport.ts";

function cleanup(path: string | undefined): void {
  if (path) rmSync(dirname(path), { recursive: true, force: true });
}

async function callFetch(args: Record<string, unknown>) {
  const { captured } = await registerAndCapture();
  return captured.tools
    .get("web_fetch")
    ?.execute?.("tc", args, undefined, undefined, createMockCtx());
}

function binaryBatchReply(call: { url: string }): Response {
  return call.url.endsWith("/a.png")
    ? new Response(new Uint8Array([9]), {
        status: 200,
        headers: { "content-type": "image/png" },
      })
    : new Response("<p>text body</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
}

describe("web_fetch binary saving", () => {
  it("saves the original bytes with extension and restrictive permissions", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    respondWith(
      new Response(bytes, {
        status: 200,
        headers: { "content-type": "image/png", "content-length": String(bytes.byteLength) },
      }),
    );
    const r = await callFetch({ url: "https://example.com/picture" });
    const details = (r as { details: FetchDetails }).details;
    const path = details.savedPath;
    const text = resultText(r);
    try {
      expect(path).toMatch(/\/pi-webbox-fetch-[^/]+\/content\.png$/);
      expect(details.contentType).toBe("image/png");
      expect(details.contentLength).toBe(bytes.byteLength);
      expect(details.finalUrl).toBe("https://example.com/picture");
      expect(details.preview?.lines).toEqual([`Binary content saved to: ${path}`]);
      expect(readFileSync(path!)).toEqual(Buffer.from(bytes));
      const mode = process.platform === "win32" ? 0o600 : statSync(path!).mode & 0o777;
      expect(mode).toBe(0o600);
      expect(text).toContain(`Binary content saved to: ${path}`);
    } finally {
      cleanup(path);
    }
  });

  it("uses .bin for unknown binary media types and ignores format", async () => {
    respondWith(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      }),
    );
    const r = await callFetch({ url: "https://example.com/blob", format: "raw" });
    const details = (r as { details: FetchDetails }).details;
    try {
      expect(details.savedPath).toMatch(/content\.bin$/);
      expect(readFileSync(details.savedPath!)).toEqual(Buffer.from([1, 2, 3]));
    } finally {
      cleanup(details.savedPath);
    }
  });

  it("saves common document types with their file extension", async () => {
    respondWith(
      new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      }),
    );
    const r = await callFetch({ url: "https://example.com/report.xlsx" });
    const details = (r as { details: FetchDetails }).details;
    try {
      expect(details.savedPath).toMatch(/content\.xlsx$/);
      expect(readFileSync(details.savedPath!)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    } finally {
      cleanup(details.savedPath);
    }
  });

  it("keeps binary items in batch results without caching them", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { captured } = await registerAndCapture();
    const fetchTool = captured.tools.get("web_fetch");
    respondWith(
      binaryBatchReply,
      binaryBatchReply,
      new Response(new Uint8Array([8]), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
    const run = (args: Record<string, unknown>) =>
      fetchTool?.execute?.("tc", args, undefined, undefined, createMockCtx());
    const batch = await run({
      urls: ["https://example.com/a.png", "https://example.com/b.html"],
    });
    const details = (batch as { details: BatchFetchDetails }).details;
    const savedPaths = details.items
      .filter((item) => item.ok)
      .map((item) => (item.ok ? item.savedPath : undefined))
      .filter((path): path is string => path !== undefined);
    try {
      expect(details.successCount).toBe(2);
      expect(savedPaths).toHaveLength(1);
      expect(resultText(batch)).toContain(savedPaths[0]!);
      const first = details.items[0];
      expect(first).toMatchObject({ ok: true, contentType: "image/png" });
      expect(first?.ok && first.contentId).toBeUndefined();

      const second = await run({ url: "https://example.com/a.png" });
      const secondDetails = (second as { details: FetchDetails }).details;
      expect(secondDetails.cached).toBeUndefined();
      expect(secondDetails.contentId).toBeUndefined();
      expect(transportCalls).toHaveLength(3);
      cleanup(secondDetails.savedPath);
    } finally {
      for (const path of savedPaths) cleanup(path);
    }
  });
});

describe("fetch download size limits", () => {
  it("checks Content-Length before reading the body", async () => {
    writeConfig({ fetch: { maxDownloadSize: 100 } });
    let cancelled = false;
    const response = new Response("unused", {
      status: 200,
      headers: { "content-type": "image/png", "content-length": "101" },
    });
    Object.defineProperty(response, "body", {
      value: {
        getReader() {
          throw new Error("body should not be read");
        },
        cancel() {
          cancelled = true;
          return Promise.resolve();
        },
      },
    });
    respondWith(response);
    await expect(callFetch({ url: "https://example.com/too-big.png" })).rejects.toThrow(
      "Binary response exceeds the 100 bytes size limit (Content-Length: 101 bytes)",
    );
    expect(cancelled).toBe(true);
  });

  it("stops a streamed binary body at the configured limit", async () => {
    writeConfig({ fetch: { maxDownloadSize: 100 } });
    let sent = 0;
    let cancelled = false;
    const chunk = new Uint8Array(60);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 3) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    respondWith(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      }),
    );
    await expect(callFetch({ url: "https://example.com/stream.bin" })).rejects.toThrow(
      "Binary response exceeds the 100 bytes size limit",
    );
    expect(cancelled).toBe(true);
  });

  it("applies the same limit to text responses", async () => {
    writeConfig({ fetch: { maxDownloadSize: 100 } });
    respondWith(
      new Response("<p>too long</p>", {
        status: 200,
        headers: { "content-type": "text/html", "content-length": "101" },
      }),
    );
    await expect(callFetch({ url: "https://example.com/page" })).rejects.toThrow(
      "Response exceeds the 100 bytes size limit (Content-Length: 101 bytes)",
    );

    const chunk = new TextEncoder().encode("x".repeat(60));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 3) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    respondWith(new Response(stream, { status: 200, headers: { "content-type": "text/plain" } }));
    await expect(callFetch({ url: "https://example.com/stream" })).rejects.toThrow(
      "Response exceeds the 100 bytes size limit",
    );
  });

  it("uses the documented default and reads numbers or human-readable sizes", () => {
    expect(resolveMaxDownloadSize({})).toBe(20 * 1024 * 1024);
    expect(resolveMaxDownloadSize({ fetch: { maxDownloadSize: 1234 } })).toBe(1234);
    expect(resolveMaxDownloadSize({ fetch: { maxDownloadSize: "10MB" } })).toBe(10 * 1024 * 1024);
    expect(resolveMaxDownloadSize({ fetch: { maxDownloadSize: "1.5 MiB" } })).toBe(
      1.5 * 1024 * 1024,
    );
    expect(resolveMaxDownloadSize({ fetch: { maxDownloadSize: "512 KB" } })).toBe(512 * 1024);
    expect(resolveMaxDownloadSize({ fetch: { maxDownloadSize: "1024" } })).toBe(1024);
    expect(resolveMaxDownloadSize({ fetch: { maxDownloadSize: 0 } })).toBe(20 * 1024 * 1024);
    expect(resolveMaxDownloadSize({ fetch: { maxDownloadSize: "10 MBs" } })).toBe(20 * 1024 * 1024);
    expect(parseByteSize("0.5KB")).toBe(512);
    expect(parseByteSize("1 GiB")).toBe(1024 ** 3);
    expect(parseByteSize("1k")).toBe(1024);
    expect(parseByteSize("1byte")).toBe(1);
    expect(parseByteSize("1bytes")).toBe(1);
    expect(parseByteSize("0")).toBeUndefined();
    expect(parseByteSize("-1MB")).toBeUndefined();
    expect(parseByteSize("nope")).toBeUndefined();
    expect(parseByteSize("1.5 MiB", { requireUnit: true })).toBe(1.5 * 1024 * 1024);
    expect(parseByteSize("350MB", { requireUnit: true })).toBe(350 * 1024 * 1024);
    expect(parseByteSize("1k", { requireUnit: true })).toBe(1024);
    expect(parseByteSize("1byte", { requireUnit: true })).toBe(1);
    expect(parseByteSize("1bytes", { requireUnit: true })).toBe(1);
    expect(parseByteSize("350", { requireUnit: true })).toBeUndefined();
    expect(parseByteSize("nope", { requireUnit: true })).toBeUndefined();
    expect(formatByteSize(350 * 1024 * 1024)).toBe("350MB");
    expect(formatByteSize(1024)).toBe("1KB");
  });
});
