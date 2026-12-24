/**
 * Persistent content cache for successful page fetches.
 *
 * The cache lives outside the single-call spill path: every entry has its own
 * opaque id, a request fingerprint used only for cache hits, and a TTL. It is
 * disabled unless the user opts in through `fetch.cache.enabled`, and callers decide
 * whether a request is eligible (for example, requests carrying configured
 * target headers are never stored).
 */

import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import type { FetchFormat } from "#src/catalog/types.ts";
import { getExtensionDir, resolveWebboxPaths } from "#src/config/config.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import { resolveByteSize } from "#src/support/bytes.ts";
import { resolveDurationMs } from "#src/support/duration.ts";

const META_FILE_NAME = "meta.json";
const CONTENT_FILE_NAME = "content.txt";
const CACHE_VERSION = 1;

const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000;
const DEFAULT_CACHE_MAX_ENTRIES = 128;
const DEFAULT_CACHE_MAX_SIZE = 128 * 1024 * 1024;

export interface ResolvedCacheSettings {
  enabled: boolean;
  ttlMs: number;
  maxEntries: number;
  maxSize: number;
  dir: string;
}

const ContentCacheMetaSchema = Type.Object({
  version: Type.Literal(CACHE_VERSION),
  contentId: Type.String(),
  requestKey: Type.String(),
  url: Type.String(),
  format: Type.Union([Type.Literal("text"), Type.Literal("markdown"), Type.Literal("raw")]),
  backend: Type.Optional(Type.String()),
  title: Type.Optional(Type.String()),
  contentType: Type.Optional(Type.String()),
  contentLength: Type.Optional(Type.Number()),
  originalContentType: Type.Optional(Type.String()),
  pageCount: Type.Optional(Type.Number()),
  finalUrl: Type.Optional(Type.String()),
  createdAt: Type.Number(),
  expiresAt: Type.Number(),
  bytes: Type.Number(),
  lines: Type.Number(),
});

export type ContentCacheMeta = Static<typeof ContentCacheMetaSchema>;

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
  maxSize: number;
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
 * @param rootDir - Extension root whose cache directory receives entries.
 * @returns Effective cache settings, including the cache directory.
 */
export function resolveCacheSettings(
  config: WebToolsConfig,
  rootDir: string = getExtensionDir(),
): ResolvedCacheSettings {
  const cache = config.fetch?.cache;
  return {
    // Off unless explicitly enabled: fetched pages can contain private data.
    enabled: cache?.enabled === true,
    ttlMs: resolveDurationMs(cache?.ttl, 60 * 1000, DEFAULT_CACHE_TTL_MS),
    maxEntries: cache?.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
    maxSize: resolveByteSize(cache?.maxSize, DEFAULT_CACHE_MAX_SIZE),
    dir: resolveWebboxPaths(rootDir).cacheDir,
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
    maxSize: settings.maxSize,
    now,
  });
}

function countLines(text: string): number {
  let lines = 1;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
    lines++;
  }
  return lines;
}

function isContentId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function parseMeta(raw: string): ContentCacheMeta | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Value.Check(ContentCacheMetaSchema, parsed) ? parsed : undefined;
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

async function removeDirectoryBestEffort(path: string): Promise<void> {
  await bestEffort(() => rm(path, { recursive: true, force: true }));
}

interface StoreEntryOptions {
  meta: ContentCacheMeta;
  input: ContentCachePutInput;
  requestKey: string;
  tempDir: string;
  root: string;
}

/** Current content-cache size and entry count. */
export interface ContentCacheStats {
  entries: number;
  bytes: number;
}

export class ContentCache {
  readonly #dir: string;
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #maxSize: number;
  readonly #now: () => number;
  #writeTail: Promise<void> = Promise.resolve();

  constructor(options: ContentCacheOptions) {
    this.#dir = options.dir;
    this.#ttlMs = options.ttlMs;
    this.#maxEntries = options.maxEntries;
    this.#maxSize = options.maxSize;
    this.#now = options.now ?? Date.now;
  }

  /**
   * Finds a live entry for the request key.
   *
   * @param key - Provider, URL and format.
   * @returns The cached entry, or `undefined` when absent/expired/corrupt.
   */
  async lookup(key: ContentCacheKey): Promise<CachedContent | undefined> {
    const requestKey = await hashCacheKey(key);
    const entries = await this.#listEntries();
    let chosen: ContentCacheMeta | undefined;
    for (const meta of entries) {
      if (meta.requestKey !== requestKey) continue;
      if (meta.expiresAt <= this.#now()) {
        await removeDirectoryBestEffort(join(this.#dir, meta.contentId));
        continue;
      }
      if (!chosen || meta.createdAt > chosen.createdAt) chosen = meta;
    }
    if (!chosen) return undefined;
    const text = await bestEffort(() =>
      readFile(join(this.#dir, chosen.contentId, CONTENT_FILE_NAME), "utf8"),
    );
    if (text === undefined) {
      await removeDirectoryBestEffort(join(this.#dir, chosen.contentId));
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
    const dir = join(this.#dir, contentId);
    const rawMeta = await bestEffort(() => readFile(join(dir, META_FILE_NAME), "utf8"));
    if (rawMeta === undefined) return undefined;
    const meta = parseMeta(rawMeta);
    if (!meta || meta.contentId !== contentId) {
      await removeDirectoryBestEffort(dir);
      return undefined;
    }
    if (meta.expiresAt <= this.#now()) {
      await removeDirectoryBestEffort(dir);
      return undefined;
    }
    const text = await bestEffort(() => readFile(join(dir, CONTENT_FILE_NAME), "utf8"));
    if (text === undefined) {
      await removeDirectoryBestEffort(dir);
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
    const requestKey = await hashCacheKey({
      provider: input.backend,
      url: input.url,
      format: input.format,
    });
    const bytes = Buffer.byteLength(input.text, "utf8");
    if (bytes > this.#maxSize) return undefined;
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
      lines: countLines(input.text),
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
    // Writes on one cache instance run in call order: concurrent puts of the
    // same request key otherwise race in #removeDuplicates and delete each
    // other, leaving no entry. The last call queued wins deterministically.
    const write = this.#writeTail.then(() =>
      this.#storeEntry({ meta, input, requestKey, tempDir, root }),
    );
    this.#writeTail = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }

  async #storeEntry(options: StoreEntryOptions): Promise<ContentCacheMeta | undefined> {
    const { meta, input, requestKey, tempDir, root } = options;
    const contentId = meta.contentId;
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
      await rename(tempDir, join(root, contentId));
    } catch {
      await removeDirectoryBestEffort(tempDir);
      return undefined;
    }

    await this.#maintain(requestKey, contentId);
    return meta;
  }

  /** Removes expired entries and enforces entry/byte limits. */
  async prune(): Promise<void> {
    await this.#maintain();
  }

  /**
   * Runs duplicate, expiry and capacity cleanup over one directory snapshot.
   *
   * @param requestKey - Request key whose older copies are duplicates.
   * @param keepContentId - The entry just stored for that request key.
   */
  async #maintain(requestKey?: string, keepContentId?: string): Promise<void> {
    const now = this.#now();
    const entries = await this.#listEntries();
    const live: ContentCacheMeta[] = [];
    for (const meta of entries) {
      const duplicate =
        requestKey !== undefined &&
        meta.requestKey === requestKey &&
        meta.contentId !== keepContentId;
      if (duplicate || meta.expiresAt <= now) {
        await removeDirectoryBestEffort(join(this.#dir, meta.contentId));
      } else {
        live.push(meta);
      }
    }
    live.sort((a, b) => a.createdAt - b.createdAt);
    let total = live.reduce((sum, meta) => sum + meta.bytes, 0);
    while (live.length > this.#maxEntries || total > this.#maxSize) {
      const oldest = live.shift();
      if (!oldest) break;
      total -= oldest.bytes;
      await removeDirectoryBestEffort(join(this.#dir, oldest.contentId));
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
      const dir = join(this.#dir, name);
      const raw = await bestEffort(() => readFile(join(dir, META_FILE_NAME), "utf8"));
      if (raw === undefined) continue;
      const meta = parseMeta(raw);
      if (!meta || meta.contentId !== name) {
        await removeDirectoryBestEffort(dir);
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
  async stats(): Promise<ContentCacheStats> {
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
    await removeDirectoryBestEffort(this.#dir);
  }
}

async function hashCacheKey(key: ContentCacheKey): Promise<string> {
  return createHash("sha256")
    .update(JSON.stringify([key.provider, key.format, key.url]))
    .digest("hex");
}
