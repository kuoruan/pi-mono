/** The host fetch engine: chunking, URL-keyed validation, fallback and cache policy. */

import { describe, expect, it, vi } from "vitest";

import type { CachedContent } from "#src/cache/content-cache.ts";
import type {
  FetchBatchContext,
  FetchItemOutcome,
  FetchQualityCheck,
  FetchResponse,
} from "#src/catalog/types.ts";
import type { FetchCache } from "#src/fetch/cache.ts";
import {
  executeFetch,
  type FetchChainCandidate,
  type FetchExecutionOptions,
} from "#src/fetch/engine.ts";
import type { UrlInterceptor } from "#src/fetch/interceptors/types.ts";
import { HTTP_FETCH_PROVIDER_META } from "#src/providers/http.ts";
import { FetchError, invalidRequestError } from "#src/support/errors.ts";

const FORMAT = "text" as const;

function candidate(
  name: string,
  maxBatch: number,
  runMany: FetchChainCandidate["runMany"],
  quality?: FetchQualityCheck,
): FetchChainCandidate {
  return { name, maxBatch, runMany, ...(quality ? { quality } : {}) };
}

function options(
  chain: readonly FetchChainCandidate[],
  overrides: Partial<FetchExecutionOptions> = {},
): FetchExecutionOptions {
  return {
    format: FORMAT,
    fresh: false,
    chain: chain.map((entry) => () => entry),
    interceptors: [],
    ...overrides,
  };
}

function response(text: string, contentType = "text/plain"): FetchResponse {
  return { text, contentType };
}

function success(url: string, text = url): FetchItemOutcome {
  return { ok: true, url, response: response(text) };
}

function failure(url: string, error: unknown): FetchItemOutcome {
  return { ok: false, url, error };
}

function cacheOf(overrides: Partial<FetchCache> = {}): FetchCache {
  return {
    lookup: async () => undefined,
    store: async () => ({ contentId: "cached-id" }),
    isCacheable: () => true,
    ...overrides,
  };
}

function cached(text: string): CachedContent {
  return {
    text,
    meta: {
      version: 1,
      contentId: "cached-id",
      requestKey: "request-key",
      url: "https://cache.test/page",
      format: "text",
      backend: "first",
      createdAt: 1_000,
      expiresAt: 9_999_999_999_999,
      bytes: text.length,
      lines: 1,
      contentType: "text/html",
    },
  };
}

describe("executeFetch — chunks and ordering", () => {
  it("chunks by maxBatch, bounds concurrency, and maps unordered outcomes by URL", async () => {
    const urls = ["a", "b", "c", "d", "e"].map((name) => `https://${name}.test/page`);
    const calls: string[][] = [];
    let active = 0;
    let maxActive = 0;
    const provider = candidate("fake", 2, async (chunk) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      calls.push([...chunk]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return chunk.toReversed().map((url) => success(url, `body:${url}`));
    });

    const results = await executeFetch(urls, options([provider], { cache: cacheOf() }));

    expect(calls.map((chunk) => chunk.length)).toEqual([2, 2, 1]);
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(results.map((item) => item.url)).toEqual(urls);
    expect(results.every((item) => item.ok && item.text.includes("body:"))).toBe(true);
    expect(results[0]?.ok && results[0].details.backend).toBe("fake");
  });

  it("rejects empty and duplicate input before touching a provider", async () => {
    const runMany = vi.fn<FetchChainCandidate["runMany"]>(async (urls) =>
      urls.map((url) => success(url)),
    );
    const base = options([candidate("fake", 2, runMany)]);
    await expect(executeFetch([], base)).rejects.toThrow("at least one URL");
    await expect(executeFetch(["https://a.test/", "https://a.test/"], base)).rejects.toThrow(
      "unique URLs",
    );
    expect(runMany).not.toHaveBeenCalled();
  });

  it("lets interceptors and cache hits skip provider calls while preserving order", async () => {
    const urls = [
      "https://intercept.test/page",
      "https://cached.test/page",
      "https://fetch.test/page",
    ];
    const runMany = vi.fn<FetchChainCandidate["runMany"]>(async (chunk) =>
      chunk.map((url) => success(url, "fresh provider")),
    );
    const store = vi.fn<FetchCache["store"]>(async () => ({ contentId: "new-id" }));
    const cache = cacheOf({
      lookup: async (_provider, url) =>
        url === "https://cached.test/page" ? cached("from cache") : undefined,
      store,
    });
    const chain = candidate("first", 4, runMany);
    const results = await executeFetch(
      urls,
      options([chain], {
        chain: [() => chain, () => candidate("second", 4, runMany)],
        cache,
        interceptors: [
          {
            name: "only-one",
            intercept: async (url) =>
              url === "https://intercept.test/page" ? response("intercepted") : null,
          },
        ],
      }),
    );

    expect(results.map((item) => item.url)).toEqual(urls);
    expect(runMany).toHaveBeenCalledTimes(1);
    expect(runMany.mock.calls[0]?.[0]).toEqual(["https://fetch.test/page"]);
    expect(store).toHaveBeenCalledTimes(1);
    const [hit, cachedResult, fetched] = results;
    expect(hit?.ok && hit.details.backend).toBeUndefined();
    expect(hit?.ok && hit.details.attempts).toBeUndefined();
    expect(cachedResult?.ok && cachedResult.text).toContain("from cache");
    expect(cachedResult?.ok && cachedResult.details.attempts).toEqual([
      { provider: "first", outcome: "success", externalRequest: false },
    ]);
    expect(fetched?.ok && fetched.details.contentId).toBe("new-id");
  });

  it("fresh bypasses cache lookup but still stores the result", async () => {
    const lookup = vi.fn<FetchCache["lookup"]>(async () => cached("old"));
    const store = vi.fn<FetchCache["store"]>(async () => ({ contentId: "new" }));
    const runMany = vi.fn<FetchChainCandidate["runMany"]>(async (urls) =>
      urls.map((url) => success(url, "new body")),
    );
    const results = await executeFetch(
      ["https://fresh.test/page"],
      options([candidate("fake", 1, runMany)], {
        fresh: true,
        cache: cacheOf({ lookup, store }),
      }),
    );

    expect(lookup).not.toHaveBeenCalled();
    expect(store).toHaveBeenCalledTimes(1);
    expect(results[0]?.ok && results[0].text).toContain("new body");
    expect(results[0]?.ok && results[0].details.contentId).toBe("new");
  });

  it("treats cache lookup failures as misses and store failures as omitted contentId", async () => {
    const runMany = vi.fn<FetchChainCandidate["runMany"]>(async (urls) =>
      urls.map((url) => success(url, "still fetched")),
    );
    const results = await executeFetch(
      ["https://cache.test/page"],
      options([candidate("fake", 1, runMany)], {
        cache: cacheOf({
          lookup: async () => {
            throw new Error("lookup broke");
          },
          store: async () => {
            throw new Error("store broke");
          },
        }),
      }),
    );

    expect(runMany).toHaveBeenCalledTimes(1);
    expect(results[0]?.ok && results[0].text).toContain("still fetched");
    expect(results[0]?.ok && results[0].details.contentId).toBeUndefined();
  });
});

describe("executeFetch — outcome validation", () => {
  const invalidEnvelopes: Array<[string, (urls: readonly string[]) => unknown]> = [
    ["non-array", () => ({ ok: true })],
    ["missing URL", (urls) => [success(urls[0]!)]],
    ["duplicate URL", (urls) => [success(urls[0]!), success(urls[0]!)]],
    ["unknown URL", (urls) => [success(urls[0]!), success("https://other.test/")]],
    [
      "conflicting failure",
      (urls) => [success(urls[0]!), success(urls[1]!), failure(urls[1]!, new Error("x"))],
    ],
    ["non-object outcome", () => [null, null]],
    [
      "invalid response body",
      (urls) => [{ ok: true, url: urls[0], response: { text: 42 } }, success(urls[1]!)],
    ],
    ["missing error field", (urls) => [{ ok: false, url: urls[0] }, success(urls[1]!)]],
  ];

  it.each(invalidEnvelopes)(
    "rejects a malformed envelope (%s) as provider-error without caching",
    async (_name, build) => {
      const urls = ["https://a.test/", "https://b.test/"];
      const store = vi.fn<FetchCache["store"]>(async () => ({ contentId: "x" }));
      const runMany = vi.fn<FetchChainCandidate["runMany"]>(
        async (chunk) => build(chunk) as readonly FetchItemOutcome[],
      );
      const results = await executeFetch(
        urls,
        options([candidate("bad", 2, runMany)], { cache: cacheOf({ store }) }),
      );

      expect(results.every((item) => !item.ok)).toBe(true);
      for (const item of results) {
        if (item.ok) throw new Error("expected failure");
        expect(item.error.category).toBe("provider-error");
      }
      expect(store).not.toHaveBeenCalled();
    },
  );

  it("accepts an unordered complete envelope and maps errors via asFetchError", async () => {
    const urls = ["https://a.test/", "https://b.test/"];
    const results = await executeFetch(
      urls,
      options([
        candidate("fake", 2, async (chunk) => [
          failure(chunk[0]!, new Error("failed a")),
          success(chunk[1]!, "b body"),
        ]),
      ]),
    );
    expect(results.map((item) => (item.ok ? "ok" : item.error.category))).toEqual([
      "provider-error",
      "ok",
    ]);
    expect(results[1]?.ok && results[1].text).toContain("b body");
  });
});

describe("executeFetch — fallback and chunk failures", () => {
  it("applies a whole-chunk rejection to that chunk only and never replays the same provider", async () => {
    const urls = ["https://a.test/", "https://b.test/", "https://c.test/", "https://d.test/"];
    const firstCalls: string[][] = [];
    const secondCalls: string[][] = [];
    const first = candidate("first", 2, async (chunk) => {
      firstCalls.push([...chunk]);
      if (chunk.includes("https://c.test/")) {
        throw new FetchError("retryable-http", "upstream 503");
      }
      return chunk.map((url) => success(url, "first body"));
    });
    const second = candidate("second", 4, async (chunk) => {
      secondCalls.push([...chunk]);
      return chunk.map((url) => success(url, "second body"));
    });

    const results = await executeFetch(urls, options([first, second]));

    expect(firstCalls.map((chunk) => chunk.length).toSorted()).toEqual([2, 2]);
    expect(secondCalls).toEqual([["https://c.test/", "https://d.test/"]]);
    expect(results.map((item) => item.url)).toEqual(urls);
    const [a, b, c] = results;
    expect(a?.ok && a.details.backend).toBe("first");
    expect(a?.ok && a.details.attempts).toEqual([
      { provider: "first", outcome: "success", externalRequest: true },
    ]);
    expect(b?.ok && b.details.fallbackUsed).toBe(false);
    expect(c?.ok && c.details.backend).toBe("second");
    expect(c?.ok && c.details.fallbackUsed).toBe(true);
    expect(c?.ok && c.details.attempts).toEqual([
      expect.objectContaining({
        provider: "first",
        outcome: "failure",
        category: "retryable-http",
        externalRequest: true,
      }),
      { provider: "second", outcome: "success", externalRequest: true },
    ]);
  });

  it("keeps a pre-send invalid-request failure off fallback while a sibling falls back", async () => {
    const urls = ["https://invalid.test/", "https://retry.test/"];
    const fallback = vi.fn<FetchChainCandidate["runMany"]>(async (chunk) =>
      chunk.map((url) => success(url, "fallback body")),
    );
    const first = candidate("first", 2, async (chunk) => [
      failure(chunk[0]!, invalidRequestError("bad request URL")),
      failure(chunk[1]!, new FetchError("retryable-http", "503")),
    ]);
    const results = await executeFetch(urls, options([first, candidate("second", 2, fallback)]));

    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback.mock.calls[0]?.[0]).toEqual(["https://retry.test/"]);
    expect(results.map((item) => (item.ok ? "ok" : item.error.category))).toEqual([
      "invalid-request",
      "ok",
    ]);
    const retried = results[1];
    expect(retried?.ok && retried.details.backend).toBe("second");
    expect(retried?.ok && retried.details.fallbackUsed).toBe(true);
  });

  it("omits attempts and fallbackUsed for a single provider", async () => {
    const results = await executeFetch(
      ["https://single.test/"],
      options([candidate("only", 1, async (urls) => urls.map((url) => success(url)))]),
    );
    expect(results[0]?.ok && results[0].details.attempts).toBeUndefined();
    expect(results[0]?.ok && results[0].details.fallbackUsed).toBeUndefined();
  });

  it("runs the http quality hook only when a chain exists and format is not raw", async () => {
    const urls = ["https://short.test/"];
    const quality = HTTP_FETCH_PROVIDER_META.fetch.quality;
    const httpShort = () =>
      candidate(
        "http",
        1,
        async (chunk) =>
          chunk.map((url) => ({
            ok: true as const,
            url,
            response: response("<p>x</p>", "text/html"),
          })),
        quality,
      );

    const alone = await executeFetch(urls, options([httpShort()]));
    expect(alone[0]?.ok).toBe(true);

    const withFallback = await executeFetch(
      urls,
      options([
        httpShort(),
        candidate("jina", 1, async (chunk) => chunk.map((url) => success(url, "jina body"))),
      ]),
    );
    expect(withFallback[0]?.ok && withFallback[0].text).toContain("jina body");
    expect(withFallback[0]?.ok && withFallback[0].details.attempts).toEqual([
      expect.objectContaining({
        provider: "http",
        outcome: "failure",
        category: "content-quality",
      }),
      expect.objectContaining({ provider: "jina", outcome: "success" }),
    ]);

    const raw = await executeFetch(
      urls,
      options(
        [
          httpShort(),
          candidate("jina", 1, async (chunk) => chunk.map((url) => success(url, "jina body"))),
        ],
        { format: "raw" },
      ),
    );
    expect(raw[0]?.ok && raw[0].text).toContain("<p>x</p>");
  });

  it("does not fall back on a configuration failure", async () => {
    const configuration = vi.fn<FetchChainCandidate["runMany"]>(async (chunk) =>
      chunk.map((url) => failure(url, new FetchError("configuration", "Proxy is misconfigured"))),
    );
    const fallback = vi.fn<FetchChainCandidate["runMany"]>(async (chunk) =>
      chunk.map((url) => success(url, "fallback body")),
    );

    const results = await executeFetch(
      ["https://config.test/"],
      options([candidate("http", 1, configuration), candidate("jina", 1, fallback)]),
    );

    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.ok === false && results[0].error.category).toBe("configuration");
    expect(fallback).not.toHaveBeenCalled();
    expect(configuration).toHaveBeenCalledTimes(1);
  });

  it("runs the quality hook on cache hits and falls back when the hit is too short", async () => {
    const urls = ["https://cache.test/page"];
    const cache = cacheOf({
      lookup: async (provider) => (provider === "http" ? cached("<p>x</p>") : undefined),
    });
    const primary = candidate(
      "http",
      1,
      async (chunk) => chunk.map((url) => success(url, "fresh body")),
      HTTP_FETCH_PROVIDER_META.fetch.quality,
    );
    const fallback = vi.fn<FetchChainCandidate["runMany"]>(async (chunk) =>
      chunk.map((url) => success(url, "fallback body")),
    );

    const results = await executeFetch(
      urls,
      options([primary, candidate("jina", 1, fallback)], { cache }),
    );

    expect(results[0]?.ok && results[0].text).toContain("fallback body");
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(results[0]?.ok && results[0].details.attempts).toEqual([
      expect.objectContaining({
        provider: "http",
        outcome: "failure",
        category: "content-quality",
        externalRequest: false,
      }),
      expect.objectContaining({ provider: "jina", outcome: "success" }),
    ]);
  });

  it("treats a throwing quality hook as an item failure and allows fallback", async () => {
    const urls = ["https://short.test/"];
    const throwing = candidate(
      "http",
      1,
      async (chunk) => chunk.map((url) => ({ ok: true as const, url, response: response("ok") })),
      () => {
        throw new Error("quality hook failed");
      },
    );
    const fallback = vi.fn<FetchChainCandidate["runMany"]>(async (chunk) =>
      chunk.map((url) => success(url, "fallback body")),
    );

    const results = await executeFetch(urls, options([throwing, candidate("jina", 1, fallback)]));

    expect(results[0]?.ok && results[0].text).toContain("fallback body");
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("does not run a quality hook for a candidate that does not declare one", async () => {
    const urls = ["https://short.test/"];
    const shortHtml = candidate("http", 1, async (chunk) =>
      chunk.map((url) => ({
        ok: true as const,
        url,
        response: response("<p>x</p>", "text/html"),
      })),
    );
    const fallback = vi.fn<FetchChainCandidate["runMany"]>(async (chunk) =>
      chunk.map((url) => success(url, "fallback body")),
    );

    const results = await executeFetch(urls, options([shortHtml, candidate("jina", 1, fallback)]));

    expect(results[0]?.ok && results[0].details.backend).toBe("http");
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("executeFetch — stage ordering and resolution failures", () => {
  it("does not resolve a candidate when an interceptor already answered", async () => {
    const resolve = vi.fn<() => FetchChainCandidate>(() => {
      throw new Error("candidate must not be prepared for an intercepted URL");
    });
    const results = await executeFetch(["https://intercept.test/"], {
      format: FORMAT,
      fresh: false,
      chain: [resolve],
      interceptors: [
        {
          name: "hit",
          intercept: async () => response("intercepted"),
        },
      ],
    });

    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.ok && results[0].text).toContain("intercepted");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("resolves the candidate before consulting the cache", async () => {
    const lookup = vi.fn<FetchCache["lookup"]>(async () => cached("from cache"));
    const results = await executeFetch(["https://cache.test/page"], {
      format: FORMAT,
      fresh: false,
      chain: [
        () => {
          throw new Error("cannot prepare provider");
        },
      ],
      interceptors: [],
      cache: cacheOf({ lookup }),
    });

    expect(lookup).not.toHaveBeenCalled();
    expect(results[0]?.ok).toBe(false);
  });

  it("fails the pending items instead of trying the next provider when a candidate cannot be prepared", async () => {
    const fallback = vi.fn<FetchChainCandidate["runMany"]>(async (urls) =>
      urls.map((url) => success(url)),
    );
    const results = await executeFetch(
      ["https://a.test/"],
      options(
        [
          {
            name: "first",
            maxBatch: 1,
            runMany: async () => [],
          } as FetchChainCandidate,
        ],
        {
          chain: [
            () => {
              throw new Error("cannot prepare first");
            },
            () => candidate("second", 1, fallback),
          ],
        },
      ),
    );

    expect(results[0]?.ok).toBe(false);
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("executeFetch — cancellation", () => {
  it("aborts the whole call when an outcome is classified cancelled", async () => {
    const fallback = vi.fn<FetchChainCandidate["runMany"]>(async (urls) =>
      urls.map((url) => success(url)),
    );
    const first = candidate("first", 2, async (urls) => [
      success(urls[0]!, "ok"),
      failure(urls[1]!, new DOMException("Aborted", "AbortError")),
    ]);

    await expect(
      executeFetch(
        ["https://a.test/", "https://b.test/"],
        options([first, candidate("second", 2, fallback)]),
      ),
    ).rejects.toMatchObject({ category: "cancelled" });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("does not schedule another chunk after an abort", async () => {
    const controller = new AbortController();
    const runMany = vi.fn<FetchChainCandidate["runMany"]>(
      async (_urls, context: FetchBatchContext) =>
        new Promise((_resolve, reject) => {
          context.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const pending = executeFetch(
      ["https://a.test/", "https://b.test/"],
      options([candidate("slow", 1, runMany)], { signal: controller.signal }),
    );
    controller.abort();

    await expect(pending).rejects.toMatchObject({ category: "cancelled" });
    expect(runMany.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("rejects an already-aborted call before interceptors or providers run", async () => {
    const controller = new AbortController();
    controller.abort();
    const intercept = vi.fn<UrlInterceptor["intercept"]>(async () => null);
    const runMany = vi.fn<FetchChainCandidate["runMany"]>(async (urls) =>
      urls.map((url) => success(url)),
    );
    await expect(
      executeFetch(
        ["https://a.test/"],
        options([candidate("fake", 1, runMany)], {
          signal: controller.signal,
          interceptors: [{ name: "spy", intercept }],
        }),
      ),
    ).rejects.toMatchObject({ category: "cancelled" });
    expect(intercept).not.toHaveBeenCalled();
    expect(runMany).not.toHaveBeenCalled();
  });
});
