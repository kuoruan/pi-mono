import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it } from "vitest";

import { ContentCache, resolveCacheSettings } from "#src/cache/content-cache.ts";
import { readConfig } from "#src/config/config.ts";
import type { FetchDetails } from "#src/fetch/content.ts";

function detailsOf<T>(result: AgentToolResult<unknown> | null | undefined): T {
  return (result as { details: T }).details;
}

import { createMockCtx, registerAndCapture, resultText, writeConfig } from "./support/index.ts";
import { resetTransport, respondWith, transportCalls } from "./support/transport.ts";

function pageReply() {
  return new Response(`<p>${"alpha beta gamma ".repeat(40)}needle here</p>`, {
    status: 200,
    headers: { "content-type": "text/html" },
  });
}

let cacheRoot: string;

beforeEach(() => {
  resetTransport();
  rmSync(resolveCacheSettings({}).dir, { recursive: true, force: true });
  cacheRoot = mkdtempSync(join(tmpdir(), "pi-webbox-cache-test-"));
});

describe("ContentCache", () => {
  it("stores, looks up and reads entries with restricted permissions", async () => {
    let now = 1000;
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxBytes: 10_000,
      now: () => now,
    });
    const meta = await cache.put({
      url: "https://example.com/a",
      format: "text",
      backend: "http",
      title: "A",
      contentType: "text/html",
      originalContentType: "application/pdf",
      pageCount: 3,
      finalUrl: "https://example.com/final",
      text: "hello cached world",
    });
    expect(meta).toBeDefined();
    const found = await cache.lookup({
      provider: "http",
      url: "https://example.com/a",
      format: "text",
    });
    expect(found?.text).toBe("hello cached world");
    expect(found?.meta.title).toBe("A");
    expect(found?.meta).toMatchObject({
      originalContentType: "application/pdf",
      pageCount: 3,
      finalUrl: "https://example.com/final",
    });
    const byId = await cache.getById(meta!.contentId);
    expect(byId?.text).toBe("hello cached world");
    now += 60_001;
    expect(await cache.getById(meta!.contentId)).toBeUndefined();
    expect(
      await cache.lookup({ provider: "http", url: "https://example.com/a", format: "text" }),
    ).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")("uses restrictive permissions for entries", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxBytes: 10_000,
    });
    const meta = await cache.put({
      url: "https://example.com/perms",
      format: "text",
      backend: "http",
      text: "body",
    });
    expect(statSync(cacheRoot).mode & 0o777).toBe(0o700);
    expect(statSync(join(cacheRoot, meta!.contentId)).mode & 0o777).toBe(0o700);
    expect(statSync(join(cacheRoot, meta!.contentId, "meta.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(cacheRoot, meta!.contentId, "content.txt")).mode & 0o777).toBe(0o600);
  });

  it("prunes expired, oldest and oversized entries", async () => {
    let now = 10;
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 100_000,
      maxEntries: 2,
      maxBytes: 12,
      now: () => now,
    });
    const first = await cache.put({
      url: "https://example.com/1",
      format: "text",
      backend: "http",
      text: "12345",
    });
    now += 1;
    const second = await cache.put({
      url: "https://example.com/2",
      format: "text",
      backend: "http",
      text: "12345",
    });
    now += 1;
    const third = await cache.put({
      url: "https://example.com/3",
      format: "text",
      backend: "http",
      text: "12345",
    });
    const stats = await cache.stats();
    expect(stats.entries).toBe(2);
    expect(stats.bytes).toBe(10);
    expect(await cache.getById(first!.contentId)).toBeUndefined();
    expect(await cache.getById(second!.contentId)).toBeDefined();
    expect(await cache.getById(third!.contentId)).toBeDefined();
  });

  it("does not write an entry whose content exceeds maxBytes", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxBytes: 5,
    });
    const meta = await cache.put({
      url: "https://example.com/large",
      format: "text",
      backend: "http",
      text: "123456",
    });
    expect(meta).toBeUndefined();
    expect(await cache.stats()).toEqual({ entries: 0, bytes: 0 });
  });

  it("treats corrupt entries as misses and rejects non-UUID ids", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxBytes: 10_000,
    });
    const meta = await cache.put({
      url: "https://example.com/a",
      format: "text",
      backend: "http",
      text: "body",
    });
    writeFileSync(join(cacheRoot, meta!.contentId, "meta.json"), "{not json");
    expect(await cache.getById(meta!.contentId)).toBeUndefined();
    expect(await cache.getById("../../etc/passwd")).toBeUndefined();
    expect(existsSync(join(cacheRoot, meta!.contentId))).toBe(false);
  });
});

describe("web_fetch + get_web_content cache integration", () => {
  it("is disabled by default and registers no get_web_content", () => {
    const { captured } = registerAndCapture();
    expect(captured.tools.has("get_web_content")).toBe(false);
  });

  it("caches fetch results, serves hits, supports fresh, paging and findText", async () => {
    writeConfig({ cache: { enabled: true } });
    const { captured } = registerAndCapture();
    expect(captured.tools.has("get_web_content")).toBe(true);
    respondWith(pageReply(), pageReply());
    const fetchTool = captured.tools.get("web_fetch");
    const first = await fetchTool?.execute?.(
      "tc",
      { url: "https://cache.example/page" },
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    const firstDetails = detailsOf<FetchDetails>(first);
    const contentId = firstDetails.contentId as string;
    expect(contentId).toMatch(/^[0-9a-f-]{36}$/);
    expect(firstDetails.cached).toBeUndefined();
    expect(transportCalls).toHaveLength(1);

    const second = await fetchTool?.execute?.(
      "tc",
      { url: "https://cache.example/page" },
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    const secondDetails = detailsOf<FetchDetails>(second);
    expect(secondDetails.contentId).toBe(contentId);
    expect(secondDetails.cached).toBe(true);
    expect(transportCalls).toHaveLength(1);

    const contentTool = captured.tools.get("get_web_content");
    const page = await contentTool?.execute?.(
      "tc",
      { contentId, offset: 5, limit: 20 },
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    expect(resultText(page)).toContain("**Cached content:** https://cache.example/page");
    expect(detailsOf<{ returnedChars: number }>(page).returnedChars).toBe(20);

    const found = await contentTool?.execute?.(
      "tc",
      { contentId, findText: "NEEDLE" },
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    expect(resultText(found)).toContain("needle");
    expect(detailsOf<{ matchCount: number }>(found).matchCount).toBe(1);

    await expect(
      contentTool?.execute?.(
        "tc",
        { contentId, findText: "needle", offset: 0 },
        undefined as never,
        undefined as never,
        createMockCtx(),
      ),
    ).rejects.toThrow(/cannot be combined/);
    await expect(
      contentTool?.execute?.(
        "tc",
        { contentId: "00000000-0000-0000-0000-000000000000" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      ),
    ).rejects.toThrow(/not found or expired/);

    const fresh = await fetchTool?.execute?.(
      "tc",
      { url: "https://cache.example/page", fresh: true },
      undefined as never,
      undefined as never,
      createMockCtx(),
    );
    const freshDetails = detailsOf<FetchDetails>(fresh);
    expect(freshDetails.cached).toBeUndefined();
    expect(freshDetails.contentId).not.toBe(contentId);
    expect(transportCalls).toHaveLength(2);
  });

  it("omits contentId when the entry is too large for the configured cache", async () => {
    writeConfig({ cache: { enabled: true, maxBytes: 1 } });
    const { captured } = registerAndCapture();
    respondWith(pageReply());
    const result = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://cache.example/too-large" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(detailsOf<FetchDetails>(result).contentId).toBeUndefined();
    expect(resultText(result)).toContain("needle here");
  });

  it("does not cache fetches that use provider target headers", async () => {
    writeConfig({
      cache: { enabled: true },
      headers: { http: { target: { "*": { "X-Token": "secret" } } } },
    });
    const { captured } = registerAndCapture();
    respondWith(
      new Response("<p>private enough</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const first = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://cache.example/private" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    expect(detailsOf<FetchDetails>(first).contentId).toBeUndefined();
  });

  it("resolves documented defaults and keeps cache opt-in", () => {
    const defaults = resolveCacheSettings({});
    expect(defaults.enabled).toBe(false);
    expect(defaults.ttlMs).toBe(60 * 60 * 1000);
    expect(defaults.maxEntries).toBe(128);
    expect(defaults.maxBytes).toBe(128 * 1024 * 1024);
    writeConfig({ cache: { enabled: true, ttlMinutes: 5, maxEntries: 3, maxBytes: 99 } });
    const configured = resolveCacheSettings(readConfig());
    expect(configured).toMatchObject({
      enabled: true,
      ttlMs: 5 * 60 * 1000,
      maxEntries: 3,
      maxBytes: 99,
    });
  });
});
