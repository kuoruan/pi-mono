/**
 * The fetch pipeline's view of the persistent content cache: cacheability
 * policy, lookup/store adapters and the cache-hit-to-response mapping in one
 * place.
 */

import type { CachedContent, ContentCache, ContentCacheKey } from "#src/cache/content-cache.ts";
import type { FetchResponse } from "#src/catalog/types.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";

interface StoredContent {
  contentId: string;
}

export interface FetchCache {
  lookup(key: ContentCacheKey): Promise<CachedContent | undefined>;
  store(key: ContentCacheKey, response: FetchResponse): Promise<StoredContent | undefined>;
  isCacheable: (key: ContentCacheKey) => boolean;
}

export function createFetchCache(
  cache: ContentCache | null,
  config: Pick<WebToolsConfig, "headers">,
): FetchCache | undefined {
  if (!cache) return undefined;
  return {
    lookup: (key) => cache.lookup(key),
    store: async (key, response) => {
      const meta = await cache.put({
        url: key.url,
        format: key.format,
        backend: key.provider,
        title: response.title,
        contentType: response.contentType,
        contentLength: response.contentLength,
        originalContentType: response.originalContentType,
        pageCount: response.pageCount,
        finalUrl: response.finalUrl,
        text: response.text,
      });
      return meta ? { contentId: meta.contentId } : undefined;
    },
    isCacheable: ({ provider, url }) => {
      const parsed = new URL(url);
      if (parsed.username || parsed.password) return false;
      const targetHeaders = config.headers?.[provider]?.target;
      return !targetHeaders || Object.keys(targetHeaders).length === 0;
    },
  };
}

export function fetchResponseFromCache(hit: CachedContent): FetchResponse {
  return {
    text: hit.text,
    title: hit.meta.title,
    contentType: hit.meta.contentType,
    contentLength: hit.meta.contentLength,
    originalContentType: hit.meta.originalContentType,
    pageCount: hit.meta.pageCount,
    finalUrl: hit.meta.finalUrl,
  };
}
