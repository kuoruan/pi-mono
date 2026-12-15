/**
 * Persistent content cache for successful page fetches.
 *
 * The cache lives outside the single-call spill path: every entry has its own
 * opaque id, a request fingerprint used only for cache hits, and a TTL. It is
 * disabled unless the user opts in through `cache.enabled`, and callers decide
 * whether a request is eligible (for example, requests carrying configured
 * target headers are never stored).
 */

import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { FetchFormat } from "#src/catalog/types.ts";
import { getExtensionDir } from "#src/config/config.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";

const CACHE_DIR_NAME = "cache";
const CONTENT_DIR_NAME = "content";
const META_FILE_NAME = "meta.json";
const CONTENT_FILE_NAME = "content.txt";
const CACHE_VERSION = 1;

export const DEFAULT_CACHE_TTL_MINUTES = 60;
export const DEFAULT_CACHE_MAX_ENTRIES = 128;
export const DEFAULT_CACHE_MAX_BYTES = 128 * 1024 * 1024;

export interface ResolvedCacheSettings {
  enabled: boolean;
  ttlMs: number;
  maxEntries: number;
  maxBytes: number;
  dir: string;
}

export interface ContentCacheMeta {
  version: 1;
  contentId: string;
  requestKey: string;
  url: string;
  format: FetchFormat;
  backend?: string;
  title?: string;
  contentType?: string;
  contentLength?: number;
  originalContentType?: string;
  pageCount?: number;
  finalUrl?: string;
  createdAt: number;
  expiresAt: number;
  bytes: number;
  lines: number;
}

export interface CachedContent {
  meta: ContentCacheMeta;
  text: string;
}

export interface ContentCachePutInput {
  url: string;
  format: FetchFormat;
  backend: string;
  title?: string;
  contentType?: string;
  contentLength?: number;
  originalContentType?: string;
  pageCount?: number;
  finalUrl?: string;
  text: string;
}

export interface ContentCacheOptions {
  dir: string;
  ttlMs: number;
  maxEntries: number;
  maxBytes: number;
  now?: () => number;
}

/** The request fields that decide whether two fetches share a cached body. */
export interface ContentCacheKey {
  provider: string;
  url: string;
  format: FetchFormat;
}

/**
 * Resolves cache settings from config, using the documented defaults for
 * omitted fields. Invalid values were already dropped by schema salvage.
 *
 * @param config - The parsed extension config.
 * @returns Effective cache settings, including the cache directory.
 */
export function resolveCacheSettings(config: WebToolsConfig): ResolvedCacheSettings {
  const cache = config.cache;
  const ttlMinutes = cache?.ttlMinutes ?? DEFAULT_CACHE_TTL_MINUTES;
  return {
    // Off unless explicitly enabled: fetched pages can contain private data.
    enabled: cache?.enabled === true,
    ttlMs: ttlMinutes * 60 * 1000,
    maxEntries: cache?.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
    maxBytes: cache?.maxBytes ?? DEFAULT_CACHE_MAX_BYTES,
    dir: join(getExtensionDir(), CACHE_DIR_NAME, CONTENT_DIR_NAME),
  };
}

/**
 * Builds the cache store for one extension load.
 *
 * @param settings - Resolved cache settings.
 * @param now - Clock override for tests.
 * @returns A cache store.
 */
export function createContentCache(
  settings: ResolvedCacheSettings,
  now: () => number = Date.now,
): ContentCache {
  return new ContentCache({
    dir: settings.dir,
    ttlMs: settings.ttlMs,
    maxEntries: settings.maxEntries,
    maxBytes: settings.maxBytes,
    now,
  });
}

function entryDir(root: string, contentId: string): string {
  return join(root, contentId);
}

function isContentId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function parseMeta(raw: string): ContentCacheMeta | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<ContentCacheMeta>;
    if (
      parsed.version !== CACHE_VERSION ||
      typeof parsed.contentId !== "string" ||
      typeof parsed.requestKey !== "string" ||
      typeof parsed.url !== "string" ||
      typeof parsed.format !== "string" ||
      typeof parsed.createdAt !== "number" ||
      typeof parsed.expiresAt !== "number" ||
      typeof parsed.bytes !== "number" ||
      typeof parsed.lines !== "number"
    ) {
      return undefined;
    }
    return parsed as ContentCacheMeta;
  } catch {
    return undefined;
  }
}

async function bestEffort<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action();
  } catch {
    return undefined;
  }
}

export class ContentCache {
  readonly #dir: string;
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #maxBytes: number;
  readonly #now: () => number;
  readonly #hash: (key: ContentCacheKey) => Promise<string>;

  constructor(options: ContentCacheOptions) {
    this.#dir = options.dir;
    this.#ttlMs = options.ttlMs;
    this.#maxEntries = options.maxEntries;
    this.#maxBytes = options.maxBytes;
    this.#now = options.now ?? Date.now;
    this.#hash = hashCacheKey;
  }

  /**
   * Finds a live entry for the request key.
   *
   * @param key - Provider, URL and format.
   * @returns The cached entry, or `undefined` when absent/expired/corrupt.
   */
  async lookup(key: ContentCacheKey): Promise<CachedContent | undefined> {
    const requestKey = await this.#hash(key);
    const entries = await this.#listEntries();
    let chosen: ContentCacheMeta | undefined;
    for (const meta of entries) {
      if (meta.requestKey !== requestKey) continue;
      if (meta.expiresAt <= this.#now()) {
        await bestEffort(() =>
          rm(entryDir(this.#dir, meta.contentId), { recursive: true, force: true }),
        );
        continue;
      }
      if (!chosen || meta.createdAt > chosen.createdAt) chosen = meta;
    }
    if (!chosen) return undefined;
    const text = await bestEffort(() =>
      readFile(join(entryDir(this.#dir, chosen.contentId), CONTENT_FILE_NAME), "utf8"),
    );
    if (text === undefined) {
      await bestEffort(() =>
        rm(entryDir(this.#dir, chosen.contentId), { recursive: true, force: true }),
      );
      return undefined;
    }
    return { meta: chosen, text };
  }

  /**
   * Reads an entry by its opaque id.
   *
   * @param contentId - The id returned to the model.
   * @returns The entry, or `undefined` when missing/expired/corrupt.
   */
  async getById(contentId: string): Promise<CachedContent | undefined> {
    if (!isContentId(contentId)) return undefined;
    const dir = entryDir(this.#dir, contentId);
    const rawMeta = await bestEffort(() => readFile(join(dir, META_FILE_NAME), "utf8"));
    if (rawMeta === undefined) return undefined;
    const meta = parseMeta(rawMeta);
    if (!meta || meta.contentId !== contentId) {
      await bestEffort(() => rm(dir, { recursive: true, force: true }));
      return undefined;
    }
    if (meta.expiresAt <= this.#now()) {
      await bestEffort(() => rm(dir, { recursive: true, force: true }));
      return undefined;
    }
    const text = await bestEffort(() => readFile(join(dir, CONTENT_FILE_NAME), "utf8"));
    if (text === undefined) {
      await bestEffort(() => rm(dir, { recursive: true, force: true }));
      return undefined;
    }
    return { meta, text };
  }

  /**
   * Stores a successful fetch and prunes old entries.
   *
   * @param input - The page body and metadata to keep.
   * @returns The stored metadata, or `undefined` when writing failed.
   */
  async put(input: ContentCachePutInput): Promise<ContentCacheMeta | undefined> {
    const contentId = randomUUID();
    const createdAt = this.#now();
    const requestKey = await this.#hash({
      provider: input.backend,
      url: input.url,
      format: input.format,
    });
    const bytes = Buffer.byteLength(input.text, "utf8");
    if (bytes > this.#maxBytes) return undefined;
    const meta: ContentCacheMeta = {
      version: CACHE_VERSION,
      contentId,
      requestKey,
      url: input.url,
      format: input.format,
      backend: input.backend,
      createdAt,
      expiresAt: createdAt + this.#ttlMs,
      bytes,
      lines: input.text.split("\n").length,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.contentType !== undefined ? { contentType: input.contentType } : {}),
      ...(input.contentLength !== undefined ? { contentLength: input.contentLength } : {}),
      ...(input.originalContentType !== undefined
        ? { originalContentType: input.originalContentType }
        : {}),
      ...(input.pageCount !== undefined ? { pageCount: input.pageCount } : {}),
      ...(input.finalUrl !== undefined ? { finalUrl: input.finalUrl } : {}),
    };

    const root = this.#dir;
    const tempDir = join(root, `.tmp-${contentId}`);
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await bestEffort(() => chmod(root, 0o700));
      await mkdir(tempDir, { mode: 0o700 });
      await writeFile(join(tempDir, META_FILE_NAME), JSON.stringify(meta), {
        encoding: "utf8",
        mode: 0o600,
      });
      await writeFile(join(tempDir, CONTENT_FILE_NAME), input.text, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(tempDir, entryDir(root, contentId));
    } catch {
      await bestEffort(() => rm(tempDir, { recursive: true, force: true }));
      return undefined;
    }

    await this.#removeDuplicates(requestKey, contentId);
    await this.prune();
    return meta;
  }

  /** Removes expired entries and enforces entry/byte limits. */
  async prune(): Promise<void> {
    const now = this.#now();
    const entries = await this.#listEntries();
    const live: ContentCacheMeta[] = [];
    for (const meta of entries) {
      if (meta.expiresAt <= now) {
        await bestEffort(() =>
          rm(entryDir(this.#dir, meta.contentId), { recursive: true, force: true }),
        );
      } else {
        live.push(meta);
      }
    }
    live.sort((a, b) => a.createdAt - b.createdAt);
    let total = live.reduce((sum, meta) => sum + meta.bytes, 0);
    while (live.length > this.#maxEntries || total > this.#maxBytes) {
      const oldest = live.shift();
      if (!oldest) break;
      total -= oldest.bytes;
      await bestEffort(() =>
        rm(entryDir(this.#dir, oldest.contentId), { recursive: true, force: true }),
      );
    }
  }

  async #removeDuplicates(requestKey: string, keepContentId: string): Promise<void> {
    const entries = await this.#listEntries();
    for (const meta of entries) {
      if (meta.requestKey === requestKey && meta.contentId !== keepContentId) {
        await bestEffort(() =>
          rm(entryDir(this.#dir, meta.contentId), { recursive: true, force: true }),
        );
      }
    }
  }

  async #listEntries(): Promise<ContentCacheMeta[]> {
    let names: string[];
    try {
      names = await readdir(this.#dir);
    } catch {
      return [];
    }
    const entries: ContentCacheMeta[] = [];
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const dir = entryDir(this.#dir, name);
      const raw = await bestEffort(() => readFile(join(dir, META_FILE_NAME), "utf8"));
      if (raw === undefined) continue;
      const meta = parseMeta(raw);
      if (!meta || meta.contentId !== name) {
        await bestEffort(() => rm(dir, { recursive: true, force: true }));
        continue;
      }
      entries.push(meta);
    }
    return entries;
  }

  /**
   * Returns the current entry count and total bytes.
   *
   * @returns Current cache statistics.
   */
  async stats(): Promise<{ entries: number; bytes: number }> {
    const entries = await this.#listEntries();
    return {
      entries: entries.length,
      bytes: entries.reduce((sum, meta) => sum + meta.bytes, 0),
    };
  }

  /**
   * Removes every entry.
   *
   * @returns Resolves once the cache directory is removed.
   */
  async clear(): Promise<void> {
    await bestEffort(() => rm(this.#dir, { recursive: true, force: true }));
  }

  /**
   * The one place that says where entries live.
   *
   * @returns The cache directory path.
   */
  get dir(): string {
    return this.#dir;
  }
}

async function hashCacheKey(key: ContentCacheKey): Promise<string> {
  return createHash("sha256")
    .update(JSON.stringify([key.provider, key.format, key.url]))
    .digest("hex");
}
