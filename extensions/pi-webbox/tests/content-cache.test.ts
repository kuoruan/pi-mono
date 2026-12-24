import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContentCache, resolveCacheSettings } from "#src/cache/content-cache.ts";
import { readConfig } from "#src/config/config.ts";
import type { FetchDetails } from "#src/fetch/content.ts";
import { formatDuration, parseDuration } from "#src/support/duration.ts";

import { writeConfig } from "./support/config.ts";
import { answerSelects, createMockCtx, runWebboxCommand } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { resultText } from "./support/tool-result.ts";
import { respondWith, transportCalls } from "./support/transport.ts";

function detailsOf<T>(result: AgentToolResult<unknown> | null | undefined): T {
  return (result as { details: T }).details;
}

function pageReply() {
  return new Response(`<p>${"alpha beta gamma ".repeat(40)}needle here</p>`, {
    status: 200,
    headers: { "content-type": "text/html" },
  });
}

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, readdir: vi.fn<typeof actual.readdir>(actual.readdir) };
});

let cacheRoot: string;

beforeEach(() => {
  rmSync(resolveCacheSettings({}).dir, { recursive: true, force: true });
  cacheRoot = mkdtempSync(join(tmpdir(), "pi-webbox-cache-test-"));
});

afterEach(() => {
  rmSync(cacheRoot, { recursive: true, force: true });
});

describe("ContentCache", () => {
  it("stores, looks up and reads entries with restricted permissions", async () => {
    let now = 1000;
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 10_000,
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
      lines: 1,
    });
    const byId = await cache.getById(meta!.contentId);
    expect(byId?.text).toBe("hello cached world");
    now += 60_001;
    expect(await cache.getById(meta!.contentId)).toBeUndefined();
    expect(
      await cache.lookup({ provider: "http", url: "https://example.com/a", format: "text" }),
    ).toBeUndefined();
  });

  it("counts lines like split for trailing newlines and empty bodies", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 10_000,
    });
    const trailing = await cache.put({
      url: "https://example.com/lines",
      format: "text",
      backend: "http",
      text: "a\nb\n",
    });
    const empty = await cache.put({
      url: "https://example.com/empty",
      format: "text",
      backend: "http",
      text: "",
    });
    expect(trailing?.lines).toBe(3);
    expect(empty?.lines).toBe(1);
  });

  it.skipIf(process.platform === "win32")("uses restrictive permissions for entries", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 10_000,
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
      maxSize: 12,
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

  it("does not write an entry whose content exceeds maxSize", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 5,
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

  it("serializes concurrent writes of one request key and keeps the last", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 10_000,
      now: () => 1000,
    });
    const input = { url: "https://example.com/race", format: "text" as const, backend: "http" };
    const [first, second] = await Promise.all([
      cache.put({ ...input, text: "first" }),
      cache.put({ ...input, text: "second" }),
    ]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(await cache.stats()).toEqual({ entries: 1, bytes: 6 });
    const hit = await cache.lookup({
      provider: "http",
      url: "https://example.com/race",
      format: "text",
    });
    expect(hit?.text).toBe("second");
  });

  it("cleans up after a successful put with one directory scan", async () => {
    const readdirMock = vi.mocked(readdir);
    readdirMock.mockClear();
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 10_000,
    });

    await cache.put({
      url: "https://example.com/scan",
      format: "text",
      backend: "http",
      text: "body",
    });

    expect(readdirMock).toHaveBeenCalledTimes(1);
  });

  it("matches whole-string lowercase context such as Greek final sigma", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { captured } = await registerAndCapture();
    respondWith(
      new Response("prefix ΟΣ suffix", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );
    const fetched = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://cache.example/greek" },
        undefined,
        undefined,
        createMockCtx(),
      );
    const contentId = detailsOf<FetchDetails>(fetched).contentId;
    const found = await captured.tools
      .get("web_cached_content")
      ?.execute?.("tc", { contentId, findText: "ος" }, undefined, undefined, createMockCtx());
    expect(
      detailsOf<{ matches: Array<{ offset: number; context: string }> }>(found).matches,
    ).toEqual([expect.objectContaining({ offset: 7 })]);
  });

  it("reports original offsets when lowercasing expands a character", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { captured } = await registerAndCapture();
    respondWith(
      new Response("İ\nneedle", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );
    const fetched = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://cache.example/unicode" },
        undefined,
        undefined,
        createMockCtx(),
      );
    const contentId = detailsOf<FetchDetails>(fetched).contentId;
    const found = await captured.tools
      .get("web_cached_content")
      ?.execute?.("tc", { contentId, findText: "needle" }, undefined, undefined, createMockCtx());
    expect(detailsOf<{ matches: Array<{ line: number; offset: number }> }>(found).matches).toEqual([
      expect.objectContaining({ line: 2, offset: 2 }),
    ]);
  });

  it("treats corrupt entries as misses and rejects non-UUID ids", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 10_000,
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

  it("treats metadata that fails the schema as a miss", async () => {
    const cache = new ContentCache({
      dir: cacheRoot,
      ttlMs: 60_000,
      maxEntries: 10,
      maxSize: 10_000,
    });
    const meta = await cache.put({
      url: "https://example.com/schema",
      format: "text",
      backend: "http",
      text: "body",
    });
    writeFileSync(
      join(cacheRoot, meta!.contentId, "meta.json"),
      JSON.stringify({ ...meta, format: "pdf", contentLength: "many" }),
    );
    expect(await cache.getById(meta!.contentId)).toBeUndefined();
    expect(existsSync(join(cacheRoot, meta!.contentId))).toBe(false);
  });
});

describe("web_fetch + web_cached_content cache integration", () => {
  it("is disabled by default and registers no web_cached_content", async () => {
    const { captured } = await registerAndCapture();
    expect(captured.tools.has("web_cached_content")).toBe(false);
  });

  it("does not rebuild web_cached_content on a same-set save", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { pi, captured } = await registerAndCapture();
    expect([...captured.tools.keys()]).toEqual(["web_search", "web_fetch", "web_cached_content"]);
    const registerTool = pi.registerTool as unknown as {
      mock: { calls: Array<[{ name: string }]> };
    };
    const before = registerTool.mock.calls.length;
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("brave-key");
    await runWebboxCommand(captured, "config", ctx);

    const rebuilt = registerTool.mock.calls.slice(before).map((call) => call[0].name);
    expect(rebuilt).toEqual(["web_search", "web_fetch"]);
    expect(captured.tools.has("web_cached_content")).toBe(true);
  });

  it("caches fetch results, serves hits, supports fresh, paging and findText", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { captured } = await registerAndCapture();
    expect(captured.tools.has("web_cached_content")).toBe(true);
    respondWith(pageReply(), pageReply());
    const fetchTool = captured.tools.get("web_fetch");
    const first = await fetchTool?.execute?.(
      "tc",
      { url: "https://cache.example/page" },
      undefined,
      undefined,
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
      undefined,
      undefined,
      createMockCtx(),
    );
    const secondDetails = detailsOf<FetchDetails>(second);
    expect(secondDetails.contentId).toBe(contentId);
    expect(secondDetails.cached).toBe(true);
    expect(transportCalls).toHaveLength(1);

    const contentTool = captured.tools.get("web_cached_content");
    const page = await contentTool?.execute?.(
      "tc",
      { contentId, offset: 5, limit: 20 },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(resultText(page)).toContain("**Cached content:** https://cache.example/page");
    expect(detailsOf<{ returnedChars: number }>(page).returnedChars).toBe(20);

    const found = await contentTool?.execute?.(
      "tc",
      { contentId, findText: "NEEDLE" },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(resultText(found)).toContain("needle");
    expect(detailsOf<{ matchCount: number; matchesTruncated?: boolean }>(found)).toMatchObject({
      matchCount: 1,
    });
    expect(detailsOf<{ matchesTruncated?: boolean }>(found).matchesTruncated).toBeUndefined();

    await expect(
      contentTool?.execute?.(
        "tc",
        { contentId, findText: "needle", offset: 0 },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/cannot be combined/);
    await expect(
      contentTool?.execute?.(
        "tc",
        { contentId: "00000000-0000-0000-0000-000000000000" },
        undefined,
        undefined,
        createMockCtx(),
      ),
    ).rejects.toThrow(/not found or expired/);

    const fresh = await fetchTool?.execute?.(
      "tc",
      { url: "https://cache.example/page", fresh: true },
      undefined,
      undefined,
      createMockCtx(),
    );
    const freshDetails = detailsOf<FetchDetails>(fresh);
    expect(freshDetails.cached).toBeUndefined();
    expect(freshDetails.contentId).not.toBe(contentId);
    expect(transportCalls).toHaveLength(2);
  });

  it("caps findText matches and reports when more exist", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { captured } = await registerAndCapture();
    respondWith(
      new Response(Array.from({ length: 25 }, (_, i) => `needle ${i}`).join("\n"), {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );
    const fetched = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://cache.example/many" },
        undefined,
        undefined,
        createMockCtx(),
      );
    const contentId = detailsOf<FetchDetails>(fetched).contentId;
    const found = await captured.tools
      .get("web_cached_content")
      ?.execute?.("tc", { contentId, findText: "needle" }, undefined, undefined, createMockCtx());
    expect(resultText(found)).toContain("Showing the first 20 matches; more matches exist.");
    expect(detailsOf<{ matchCount: number; matchesTruncated?: boolean }>(found)).toMatchObject({
      matchCount: 20,
      matchesTruncated: true,
    });
  });

  it("reports match lines across lines and handles offsets past the end", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { captured } = await registerAndCapture();
    respondWith(
      new Response("first needle\nsecond line\nthird needle", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );
    const fetched = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://cache.example/lines" },
        undefined,
        undefined,
        createMockCtx(),
      );
    const contentId = detailsOf<FetchDetails>(fetched).contentId;
    const contentTool = captured.tools.get("web_cached_content");

    const found = await contentTool?.execute?.(
      "tc",
      { contentId, findText: "needle" },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(
      detailsOf<{
        totalLines: number;
        matchCount: number;
        matches: Array<{ line: number; offset: number }>;
      }>(found),
    ).toMatchObject({
      totalLines: 3,
      matchCount: 2,
      matches: [
        { line: 1, offset: 6 },
        { line: 3, offset: 31 },
      ],
    });

    const pastEnd = await contentTool?.execute?.(
      "tc",
      { contentId, offset: 9999 },
      undefined,
      undefined,
      createMockCtx(),
    );
    expect(resultText(pastEnd)).toContain(
      "[Offset 9999 is past the end of this content (37 characters).]",
    );
    expect(
      detailsOf<{ offset: number; returnedChars: number; totalLines: number }>(pastEnd),
    ).toMatchObject({ offset: 9999, returnedChars: 0, totalLines: 3 });
  });

  it("omits contentId when the entry is too large for the configured cache", async () => {
    writeConfig({ fetch: { cache: { enabled: true, maxSize: 1 } } });
    const { captured } = await registerAndCapture();
    respondWith(pageReply());
    const result = await captured.tools
      .get("web_fetch")
      ?.execute?.(
        "tc",
        { url: "https://cache.example/too-large" },
        undefined,
        undefined,
        createMockCtx(),
      );
    expect(detailsOf<FetchDetails>(result).contentId).toBeUndefined();
    expect(resultText(result)).toContain("needle here");
  });

  it("does not cache fetches that use provider target headers", async () => {
    writeConfig({
      fetch: { cache: { enabled: true } },
      headers: { http: { target: { "*": { "X-Token": "secret" } } } },
    });
    const { captured } = await registerAndCapture();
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
        undefined,
        undefined,
        createMockCtx(),
      );
    expect(detailsOf<FetchDetails>(first).contentId).toBeUndefined();
  });

  it("resolves documented defaults and keeps cache opt-in", () => {
    const defaults = resolveCacheSettings({});
    expect(defaults.enabled).toBe(false);
    expect(defaults.ttlMs).toBe(60 * 60 * 1000);
    expect(defaults.maxEntries).toBe(128);
    expect(defaults.maxSize).toBe(128 * 1024 * 1024);
    writeConfig({
      fetch: { cache: { enabled: true, ttl: 5, maxEntries: 3, maxSize: 99 } },
    });
    const configured = resolveCacheSettings(readConfig());
    expect(configured).toMatchObject({
      enabled: true,
      ttlMs: 5 * 60 * 1000,
      maxEntries: 3,
      maxSize: 99,
    });
  });

  it("parses duration units and rejects invalid values", () => {
    expect(parseDuration("500ms")).toBe(500);
    expect(parseDuration("90s")).toBe(90_000);
    expect(parseDuration("2m")).toBe(120_000);
    expect(parseDuration("1.5h")).toBe(5_400_000);
    expect(parseDuration("2d")).toBe(172_800_000);
    expect(parseDuration("1H")).toBe(3_600_000);
    expect(parseDuration("60")).toBeUndefined();
    expect(parseDuration("0m")).toBeUndefined();
    expect(parseDuration("1w")).toBeUndefined();
    expect(formatDuration(30_000)).toBe("30s");
    expect(formatDuration(90_000)).toBe("90s");
    expect(formatDuration(1500)).toBe("1500ms");
  });

  it("parses a human-readable cache ttl to milliseconds", () => {
    writeConfig({
      fetch: { cache: { enabled: true, ttl: "1.5h" } },
    });
    expect(resolveCacheSettings(readConfig()).ttlMs).toBe(90 * 60 * 1000);
    writeConfig({
      fetch: { cache: { enabled: true, ttl: "30m" } },
    });
    expect(resolveCacheSettings(readConfig()).ttlMs).toBe(30 * 60 * 1000);
  });

  it("parses a human-readable cache maxSize to bytes", () => {
    writeConfig({
      fetch: { cache: { enabled: true, maxSize: "2 KiB" } },
    });
    expect(resolveCacheSettings(readConfig()).maxSize).toBe(2 * 1024);
  });
});
