/**
 * The fetch pipeline's view of the persistent content cache: cacheability
 * policy, lookup/store adapters and the cache-hit-to-response mapping in one
 * place.
 */

import type { CachedContent, ContentCache } from "#src/cache/content-cache.ts";
import type { FetchFormat, FetchResponse } from "#src/catalog/types.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";

export interface FetchCache {
  lookup(provider: string, url: string, format: FetchFormat): Promise<CachedContent | undefined>;
  store(input: {
    provider: string;
    url: string;
    format: FetchFormat;
    response: FetchResponse;
  }): Promise<{ contentId: string } | undefined>;
  isCacheable: (provider: string, url: string) => boolean;
}

export function createFetchCache(
  cache: ContentCache | null,
  config: WebToolsConfig,
): FetchCache | undefined {
  if (!cache) return undefined;
  return {
    lookup: (provider, url, format) => cache.lookup({ provider, url, format }),
    store: async ({ provider, url, format, response }) => {
      const meta = await cache.put({
        url,
        format,
        backend: provider,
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
    isCacheable: (provider, target) => {
      const parsed = new URL(target);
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
