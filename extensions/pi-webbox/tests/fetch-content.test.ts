/**
 * `fetchUrlContent` — the `web_fetch` pipeline, tested at its own interface.
 *
 * The tool-level tests already prove the wiring; these prove the order the
 * module owns: interceptor, then the fetch provider, then truncation, then the
 * spill file. The page fetcher is built over stub network ports, so nothing
 * here replaces a module or reaches a socket.
 */

import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { DEFAULT_MAX_LINES } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  FetchFormat,
  FetchResponse,
  PageFetcher,
  ProviderDefinition,
} from "#src/catalog/types.ts";
import { MAX_REDIRECTS } from "#src/constants.ts";
import type { FetchCache } from "#src/fetch/cache.ts";
import type { FetchContentResult } from "#src/fetch/content.ts";
import { executeFetch } from "#src/fetch/engine.ts";
import type { UrlInterceptor } from "#src/fetch/interceptors/types.ts";
import { createPageFetcher } from "#src/fetch/page.ts";
import { parseAndAssertHttpUrl, type ResolveHost } from "#src/fetch/url-guard.ts";
import { HTTP_FETCH_PROVIDER_META } from "#src/providers/http.ts";

import { resetVolume } from "./support/memfs.ts";
import { fetchCandidateFor } from "./support/providers.ts";
import {
  disposedCalls,
  publicResolveHost,
  requestTransport,
  respondWith,
  transportCalls,
} from "./support/transport.ts";

// Spilled content lands in the in-memory volume, not in the real temp dir.
vi.mock("node:fs");
vi.mock("node:fs/promises");

/** A resolution the test scripts by hand, or a promise it settles later. */
type ResolveAnswer = string[] | (() => Promise<string[]>);

/** Name resolutions the next requests will see, in order. */
const resolutions: ResolveAnswer[] = [];

// The guard resolves before each hop; these tests script that answer instead of
// touching DNS, and fall back to one public address.
const testResolveHost: ResolveHost = async (hostname) => {
  const next = resolutions.shift();
  if (!next) return publicResolveHost(hostname);
  return typeof next === "function" ? next() : next;
};

/** The one fetcher this suite's providers use. */
const pageFetcher = createPageFetcher({ request: requestTransport, resolveHost: testResolveHost });

/** A lookup a test settles by hand, so a cancel can land mid-resolution. */
interface DeferredLookup {
  promise: Promise<string[]>;
  resolve: (addresses: string[]) => void;
}

/** The two counters an `endlessBody` stream exposes while it runs. */
interface StreamState {
  produced: number;
  cancelled: boolean;
}

/**
 * A name resolution a test resolves by hand, so a cancel can land mid-lookup.
 *
 * @returns The promise and its resolver.
 */
function createDeferredLookup(): DeferredLookup {
  const deferred: { resolve: (addresses: string[]) => void } = {
    resolve: () => {},
  };
  const promise = new Promise<string[]>((resolve) => {
    deferred.resolve = resolve;
  });
  return { promise, resolve: deferred.resolve };
}

beforeEach(() => {
  resetVolume();
  resolutions.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The built-in plain-HTTP provider (`http`): every test that exercises
 * HTTP/HTML/truncation selects it explicitly.
 *
 * @returns A fresh adapter.
 */
function httpProvider(): ProviderDefinition {
  return HTTP_FETCH_PROVIDER_META;
}

type SingleFetchImpl = (url: string, format: FetchFormat) => Promise<FetchResponse>;

function fullProvider(fetchImpl: SingleFetchImpl): ProviderDefinition {
  return {
    name: "fake",
    label: "Fake",
    fetch: {
      maxBatch: 1,
      runMany: async (urls, context) =>
        Promise.all(
          urls.map(async (url) => ({
            ok: true as const,
            url,
            response: await fetchImpl(url, context.format),
          })),
        ),
    },
  };
}

interface TestFetchOptions {
  format: FetchFormat;
  provider: ProviderDefinition | (() => ProviderDefinition);
  interceptors: UrlInterceptor[];
  signal?: AbortSignal;
  fresh?: boolean;
  cache?: FetchCache;
  pageFetcher?: PageFetcher;
}

async function fetchUrlContent(
  url: string,
  options: TestFetchOptions,
): Promise<FetchContentResult> {
  const runtime = { pageFetcher: options.pageFetcher ?? pageFetcher };
  const chain = [
    () => {
      const definition =
        typeof options.provider === "function" ? options.provider() : options.provider;
      if (!definition.fetch) throw new Error(`provider "${definition.name}" has no fetch`);
      return fetchCandidateFor(definition.fetch, { name: definition.name, runtime });
    },
  ];
  const [result] = await executeFetch([url], {
    format: options.format,
    fresh: options.fresh ?? false,
    signal: options.signal,
    chain,
    interceptors: options.interceptors,
    cache: options.cache,
  });
  if (!result) throw new Error("missing fetch result");
  if (!result.ok) throw result.error;
  return result;
}

async function previewFetch(text: string) {
  return (
    await fetchUrlContent("https://example.com/preview", {
      format: "text",
      provider: fullProvider(async () => ({ text })),
      interceptors: [],
    })
  ).details.preview;
}

function interceptor(result: FetchResponse | null, spy?: () => void): UrlInterceptor {
  return {
    name: "fake-interceptor",
    intercept: async () => {
      spy?.();
      return result;
    },
  };
}

function html(body: string, title?: string): Response {
  const page = title ? `<html><title>${title}</title><body>${body}</body></html>` : body;
  return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
}

describe("fetchUrlContent — dispatch order", () => {
  it("lets an interceptor answer first, without consulting the provider", async () => {
    const providerFetch = vi.fn<SingleFetchImpl>();
    const { text } = await fetchUrlContent("https://example.com/repo", {
      format: "text",
      provider: fullProvider(providerFetch),
      interceptors: [interceptor({ text: "# from interceptor" })],
    });
    expect(text).toContain("from interceptor");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("falls through to the provider's native fetch when no interceptor claims the URL", async () => {
    const stub = vi.fn<SingleFetchImpl>(async () => ({ text: "from provider" }));
    const { text } = await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider: fullProvider(stub),
      interceptors: [interceptor(null)],
    });
    expect(text).toContain("from provider");
    expect(stub).toHaveBeenCalledWith("https://example.com/page", "text");
  });

  it("does not fall back to the generic fetch when the provider's own fetch fails", async () => {
    // A second request on the user's behalf would turn the provider's error into
    // a silent scrape, so the failure is reported as-is.
    respondWith(html("<p>generic body</p>", "Generic"));
    const failure = new Error("extraction failed");
    await expect(
      fetchUrlContent("https://example.com/page", {
        format: "text",
        provider: fullProvider(async () => {
          throw failure;
        }),
        interceptors: [],
      }),
    ).rejects.toThrow("extraction failed");
    expect(transportCalls).toHaveLength(0);
  });

  it("does not resolve the provider when an interceptor answers", async () => {
    // Resolving a provider can fail on a missing credential; a URL specialist
    // must get first refusal before that can happen.
    const resolve = vi.fn<() => ProviderDefinition>(() => {
      throw new Error('Provider "tavily" needs an API key');
    });
    const { text } = await fetchUrlContent("https://github.com/o/r/blob/main/a.ts", {
      format: "text",
      provider: resolve,
      interceptors: [interceptor({ text: "# from interceptor" })],
    });
    expect(text).toContain("from interceptor");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("resolves the provider once, after the interceptors decline", async () => {
    respondWith(html("<p>generic body</p>", "Generic"));
    const resolve = vi.fn<() => ProviderDefinition>(() => httpProvider());
    await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider: resolve,
      interceptors: [interceptor(null)],
    });
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("uses the plain-HTTP path of the http provider", async () => {
    respondWith(html("<p>generic body</p>", "Generic"));

    const { text, details } = await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider: httpProvider(),
      interceptors: [],
    });
    expect(text).toContain("generic body");
    expect(details.title).toBe("Generic");
  });
});

describe("fetchUrlContent — truncation and spill", () => {
  it("spills content that exceeds the line budget and reports the path", async () => {
    const body = Array.from({ length: DEFAULT_MAX_LINES + 50 }, (_, i) => `line ${i}`).join("\n");
    const { text, details } = await fetchUrlContent("https://example.com/big", {
      format: "text",
      provider: fullProvider(async () => ({ text: body })),
      interceptors: [],
    });

    expect(details.truncation?.truncated).toBe(true);
    expect(details.fullOutputPath).toBeDefined();
    const fullPath = details.fullOutputPath as string;
    try {
      expect(readFileSync(fullPath, "utf-8")).toBe(body);
      expect(text).toContain("[Content truncated:");
      expect(text).toContain(`Full content saved to: ${fullPath}`);
    } finally {
      // The spill directory lives in the mocked filesystem; the test that created it removes it.
      rmSync(dirname(fullPath), { recursive: true, force: true });
    }
  });

  it("previews the body's first lines and counts the rest", async () => {
    const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const { details } = await fetchUrlContent("https://example.com/long", {
      format: "text",
      provider: fullProvider(async () => ({ text: body, title: "Long" })),
      interceptors: [],
    });

    expect(details.truncation).toBeUndefined();
    expect(details.preview?.lines).toEqual(Array.from({ length: 15 }, (_, i) => `line ${i + 1}`));
    expect(details.preview?.omittedLines).toBe(25);
  });

  it("keeps split semantics for empty bodies and trailing newlines in previews", async () => {
    const firstFifteen = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`);

    expect(await previewFetch("")).toEqual({ lines: [""], omittedLines: 0 });
    expect(await previewFetch("line 1\n")).toEqual({ lines: ["line 1", ""], omittedLines: 0 });
    expect(await previewFetch([...firstFifteen, "line 16"].join("\n"))).toEqual({
      lines: firstFifteen,
      omittedLines: 1,
    });
    expect(await previewFetch(`${firstFifteen.join("\n")}\nline 16\n`)).toEqual({
      lines: firstFifteen,
      omittedLines: 2,
    });
  });

  it("leaves short content untouched and spills nothing", async () => {
    const { text, details } = await fetchUrlContent("https://example.com/small", {
      format: "text",
      provider: fullProvider(async () => ({ text: "just one line", contentType: "text/plain" })),
      interceptors: [],
    });
    expect(details.truncation).toBeUndefined();
    expect(details.fullOutputPath).toBeUndefined();
    expect(text).toBe(
      "**Fetched:** https://example.com/small\n**Content-Type:** text/plain\n\njust one line",
    );
  });

  it("carries title and content type into the header", async () => {
    const { text } = await fetchUrlContent("https://example.com/doc", {
      format: "text",
      provider: fullProvider(async () => ({
        text: "body",
        title: "Doc",
        contentType: "text/html",
      })),
      interceptors: [],
    });
    expect(text.startsWith("**Fetched:** https://example.com/doc\n**Title:** Doc")).toBe(true);
  });
});

describe("parseAndAssertHttpUrl — the tool boundary", () => {
  it("accepts http and https", () => {
    expect(parseAndAssertHttpUrl("https://example.com/a").hostname).toBe("example.com");
    expect(parseAndAssertHttpUrl("http://example.com/a").protocol).toBe("http:");
  });

  it("rejects a non-http protocol before any network work", () => {
    expect(() => parseAndAssertHttpUrl("file:///etc/passwd")).toThrow(
      /Unsupported URL protocol: file:/,
    );
  });

  it("rejects an unparseable URL", () => {
    expect(() => parseAndAssertHttpUrl("not a url")).toThrow(/Invalid URL/);
  });
});

async function fetchPage(url: string): Promise<void> {
  await fetchUrlContent(url, { format: "text", provider: httpProvider(), interceptors: [] });
}

describe("direct fetch — the connection is bound to the validated address", () => {
  it("pins the resolver's public address for the request", async () => {
    respondWith(html("<p>ok</p>"));
    await fetchPage("https://example.com/page");
    expect(transportCalls[0].addresses).toEqual(["93.184.216.34"]);
  });

  it("does not connect when the name resolves to a blocked address", async () => {
    respondWith(html("<p>ok</p>"));
    resolutions.push(["10.0.0.5"]);
    await expect(fetchPage("https://internal.example/page")).rejects.toThrow(
      /it resolves to a blocked address/,
    );
    expect(transportCalls).toHaveLength(0);
  });

  it("refuses a resolution that is not an IP literal", async () => {
    respondWith(html("<p>ok</p>"));
    resolutions.push(["not-an-address"]);
    await expect(fetchPage("https://odd.example/page")).rejects.toThrow(
      /it resolves to a blocked address/,
    );
    expect(transportCalls).toHaveLength(0);
  });

  it("pins each redirect hop to the address validated for that hop", async () => {
    resolutions.push(["93.184.216.34"], ["1.1.1.1"]);
    respondWith(
      new Response(null, { status: 302, headers: { location: "https://other.example/next" } }),
      html("<p>ok</p>"),
    );
    const { text } = await fetchUrlContent("https://example.com/start", {
      format: "text",
      provider: httpProvider(),
      interceptors: [],
    });
    expect(text).toContain("ok");
    expect(transportCalls.map((call) => new URL(call.url).hostname)).toEqual([
      "example.com",
      "other.example",
    ]);
    expect(transportCalls[0].addresses).toEqual(["93.184.216.34"]);
    expect(transportCalls[1].addresses).toEqual(["1.1.1.1"]);
  });

  it("refuses a redirect to a private literal without requesting it", async () => {
    respondWith(
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
    );
    await expect(fetchPage("https://example.com/start")).rejects.toThrow(
      /Refusing to fetch non-public address/,
    );
    expect(transportCalls).toHaveLength(1);
  });

  it("stops at the redirect limit", async () => {
    respondWith(
      ...Array.from(
        { length: MAX_REDIRECTS + 1 },
        () => (call: { url: string }) =>
          new Response(null, { status: 302, headers: { location: call.url } }),
      ),
    );
    await expect(fetchPage("https://example.com/loop")).rejects.toThrow(
      new RegExp(`Too many redirects \\(more than ${MAX_REDIRECTS}\\)`),
    );
    expect(transportCalls).toHaveLength(MAX_REDIRECTS + 1);
  });
});

/**
 * A body that keeps producing chunks until `chunks` are consumed.
 *
 * @param chunk - The bytes to enqueue per chunk.
 * @param chunks - How many chunks to produce before closing.
 * @returns The stream, plus whether it was cancelled and how much it produced.
 */
function endlessBody(
  chunk: Uint8Array,
  chunks: number,
): { stream: ReadableStream<Uint8Array>; state: StreamState } {
  const state = { produced: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.produced >= chunks) {
        controller.close();
        return;
      }
      state.produced += 1;
      controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

const MEDIA_TYPE_CASES = [
  { type: "text/html; charset=utf-8", accepted: true },
  { type: "TEXT/HTML", accepted: true },
  { type: "text/plain", accepted: true },
  { type: "application/json", accepted: true },
  { type: "application/ld+json; charset=utf-8", accepted: true },
  { type: "application/atom+xml", accepted: true },
  { type: "image/png", accepted: false, extension: ".png" },
  { type: "application/octet-stream", accepted: false, extension: ".bin" },
  { type: "font/woff2", accepted: false, extension: ".woff2" },
] as const;

function fetchTyped(type: string): Promise<FetchContentResult> {
  respondWith(new Response("body", { status: 200, headers: { "content-type": type } }));
  return fetchUrlContent("https://example.com/file", {
    format: "text",
    provider: httpProvider(),
    interceptors: [],
  });
}

async function extractHtml(body: string): Promise<string> {
  respondWith(html(body));
  const { text } = await fetchUrlContent("https://example.com/page", {
    format: "text",
    provider: httpProvider(),
    interceptors: [],
  });
  return text;
}

describe("direct fetch — content-type gate", () => {
  it.each(MEDIA_TYPE_CASES.filter((c) => c.accepted))("$type is read as text", async ({ type }) => {
    // The body itself must come out, with the gate's verdict echoed in the header.
    await expect(fetchTyped(type)).resolves.toMatchObject({
      text: `**Fetched:** https://example.com/file\n**Content-Type:** ${type}\n\nbody`,
    });
  });

  it.each(MEDIA_TYPE_CASES.filter((c) => !c.accepted))(
    "$type is saved as a binary temp file",
    async ({ type, extension }) => {
      const { text, details } = await fetchTyped(type);
      expect(text).toContain(`**Content-Type:** ${type}`);
      expect(text).toContain("Binary content saved to:");
      expect(details.contentType).toBe(type);
      expect(details.savedPath).toBeDefined();
      expect(details.savedPath).toMatch(new RegExp(`content\\${extension}$`));
      expect(readFileSync(details.savedPath!)).toEqual(Buffer.from("body"));
    },
  );

  it("echoes the header exactly as received when saving a binary file", async () => {
    // The header is echoed verbatim, while the extension comes from its bare
    // media type: casing and parameters do not change the file type.
    const { text, details } = await fetchTyped("IMAGE/PNG; charset=binary");
    expect(text).toContain("**Content-Type:** IMAGE/PNG; charset=binary");
    expect(details.savedPath).toMatch(/content\.png$/);
  });

  it("refuses an unrecognized content type and echoes the header verbatim", async () => {
    await expect(fetchTyped("IMAGE/X-UNKNOWN; charset=binary")).rejects.toThrow(
      "Unsupported content type: IMAGE/X-UNKNOWN; charset=binary. web_fetch supports text, PDF and recognized binary types.",
    );
  });

  it("converts a TEXT/HTML body as HTML instead of returning its markup", async () => {
    respondWith(
      new Response("<p>a &amp; b</p><p>second paragraph</p>", {
        status: 200,
        headers: { "content-type": "TEXT/HTML; charset=UTF-8" },
      }),
    );
    const { text } = await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider: httpProvider(),
      interceptors: [],
    });

    expect(text).toContain("a & b");
    expect(text).toContain("second paragraph");
    expect(text).not.toContain("<p>");
  });

  it("accepts a response with no content-type at all", async () => {
    respondWith(new Response("plain body", { status: 200 }));
    const { text } = await fetchUrlContent("https://example.com/raw", {
      format: "text",
      provider: httpProvider(),
      interceptors: [],
    });
    expect(text).toContain("plain body");
  });
});

describe("direct fetch — HTML extraction", () => {
  it("decodes named and decimal entities", async () => {
    expect(await extractHtml("<p>a &amp; b &lt;tag&gt; &#39;q&#39;</p>")).toContain(
      "a & b <tag> 'q'",
    );
  });

  it("decodes hex entities, which is how React and Next.js emit apostrophes", async () => {
    expect(await extractHtml("<p>it&#x27;s here</p>")).toContain("it's here");
  });

  it("decodes numeric entities above the basic plane as code points", async () => {
    expect(await extractHtml("<p>&#128512;</p>")).toContain("\u{1F600}");
  });

  it("decodes entities exactly once, leaving a literal escaped tag escaped", async () => {
    // A page that documents `&lt;b&gt;` must not turn it into markup text.
    expect(await extractHtml("<p>&amp;lt;b&amp;gt;</p>")).toContain("&lt;b&gt;");
  });

  it("leaves unknown entities alone and replaces malformed numeric code points", async () => {
    const text = await extractHtml("<p>&bogus; &#xD800; &#1114112;</p>");
    expect(text).toContain("&bogus;");
    expect(text).toContain("\uFFFD \uFFFD");
    expect(text).not.toContain("&#xD800;");
    expect(text).not.toContain("&#1114112;");
  });
});

describe("direct fetch — releases every request it opens", () => {
  it("releases the agent after a successful read", async () => {
    respondWith(html("<p>ok</p>"));
    await fetchPage("https://example.com/page");
    expect(disposedCalls).toHaveLength(1);
  });

  it("releases each redirect hop as well as the final response", async () => {
    respondWith(
      new Response(null, { status: 302, headers: { location: "https://example.com/next" } }),
      html("<p>ok</p>"),
    );
    await fetchPage("https://example.com/start");
    expect(disposedCalls).toHaveLength(2);
  });

  it("releases the agent after saving a binary response", async () => {
    respondWith(new Response("binary", { status: 200, headers: { "content-type": "image/png" } }));
    const result = await pageFetcher.fetch("https://example.com/file.png", "text");
    expect(result.binary?.bytes).toEqual(new TextEncoder().encode("binary"));
    expect(disposedCalls).toHaveLength(1);
  });

  it("releases the agent when the content type is unsupported", async () => {
    respondWith(
      new Response("binary", { status: 200, headers: { "content-type": "image/x-unknown" } }),
    );
    await expect(fetchPage("https://example.com/file.xyz")).rejects.toThrow(
      /Unsupported content type/,
    );
    expect(disposedCalls).toHaveLength(1);
  });

  it("releases the agent when the status is not ok", async () => {
    respondWith(new Response("nope", { status: 404, statusText: "Not Found" }));
    await expect(fetchPage("https://example.com/missing")).rejects.toThrow(
      "HTTP 404 Not Found for https://example.com/missing (Content-Type: text/plain;charset=UTF-8; Response: nope)",
    );
    expect(disposedCalls).toHaveLength(1);
  });

  it("names the status alone when the response carries no reason phrase", async () => {
    // HTTP/2 responses never have one, so the common case is the bare code.
    respondWith(new Response(null, { status: 429 }));
    await expect(fetchPage("https://example.com/missing")).rejects.toThrow(
      "HTTP 429 for https://example.com/missing",
    );
  });

  it("reports content type, retry-after and a normalised text error snippet", async () => {
    respondWith(
      new Response("<p>Too\n many\t requests</p>", {
        status: 429,
        statusText: "Too Many Requests",
        headers: {
          "content-type": "text/html; charset=utf-8",
          "retry-after": "120",
        },
      }),
    );
    await expect(fetchPage("https://example.com/limited")).rejects.toThrow(
      "HTTP 429 Too Many Requests for https://example.com/limited (Content-Type: text/html; charset=utf-8; Retry-After: 120; Response: <p>Too many requests</p>)",
    );
    expect(disposedCalls).toHaveLength(1);
  });

  it("caps a long text error body and cancels the rest of the stream", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("x".repeat(5000)));
      },
      cancel() {
        cancelled = true;
      },
    });
    respondWith(
      new Response(stream, {
        status: 500,
        headers: { "content-type": "text/plain" },
      }),
    );
    await expect(fetchPage("https://example.com/fail")).rejects.toThrow(
      `HTTP 500 for https://example.com/fail (Content-Type: text/plain; Response: ${"x".repeat(300)}…)`,
    );
    expect(cancelled).toBe(true);
    expect(disposedCalls).toHaveLength(1);
  });

  it("does not read a binary error body for a snippet", async () => {
    respondWith(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 403,
        statusText: "Forbidden",
        headers: { "content-type": "application/octet-stream" },
      }),
    );
    await expect(fetchPage("https://example.com/denied")).rejects.toThrow(
      "HTTP 403 Forbidden for https://example.com/denied (Content-Type: application/octet-stream)",
    );
    expect(disposedCalls).toHaveLength(1);
  });

  it("keeps the HTTP error when reading the error body fails", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("connection reset"));
      },
    });
    respondWith(
      new Response(stream, {
        status: 502,
        statusText: "Bad Gateway",
        headers: { "content-type": "text/plain" },
      }),
    );
    await expect(fetchPage("https://example.com/bad")).rejects.toThrow(
      "HTTP 502 Bad Gateway for https://example.com/bad (Content-Type: text/plain)",
    );
    expect(disposedCalls).toHaveLength(1);
  });

  it("does not wait indefinitely for a stalled error body", async () => {
    vi.useFakeTimers();
    try {
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      });
      respondWith(
        new Response(stream, {
          status: 504,
          statusText: "Gateway Timeout",
          headers: { "content-type": "text/plain" },
        }),
      );
      const pending = fetchPage("https://example.com/stalled").catch(
        (error: unknown) => (error as Error).message,
      );
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toBe(
        "HTTP 504 Gateway Timeout for https://example.com/stalled (Content-Type: text/plain)",
      );
      expect(cancelled).toBe(true);
      expect(disposedCalls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates the caller's cancellation signal to the transport", async () => {
    const controller = new AbortController();
    respondWith(html("<p>ok</p>"));
    await fetchUrlContent("https://example.com/page", {
      format: "text",
      signal: controller.signal,
      provider: httpProvider(),
      interceptors: [],
    });
    expect(transportCalls[0].signal).toBe(controller.signal);
  });

  it("does not start the next hop after an abort", async () => {
    const controller = new AbortController();
    respondWith((call: { url: string }) => {
      controller.abort();
      return new Response(null, { status: 302, headers: { location: `${call.url}/next` } });
    });
    await expect(
      fetchUrlContent("https://example.com/start", {
        format: "text",
        signal: controller.signal,
        provider: httpProvider(),
        interceptors: [],
      }),
    ).rejects.toThrow("This operation was aborted");
    expect(transportCalls).toHaveLength(1);
  });
});

describe("direct fetch — the body is read under a cap", () => {
  it("stops at the cap and cancels the rest of the stream", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    const { stream, state } = endlessBody(chunk, 100);
    respondWith(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain", "content-length": "1024" },
      }),
    );

    // The generic fetch directly, not `web_fetch`: the tool re-truncates what
    // it renders, so only this layer shows what was actually downloaded.
    const { text, contentLength } = await pageFetcher.fetch("https://example.com/huge", "text");

    // The stream prefetches one chunk ahead, so a fifth is pulled; the
    // remaining ninety-five are never produced. The text itself is a hard cap:
    // only the bytes that fit are decoded, never the whole overrunning chunk.
    expect(state.produced).toBeLessThan(10);
    expect(text.length).toBeLessThanOrEqual(4 * 1024 * 1024 + 200);
    expect(state.cancelled).toBe(true);
    expect(text).toContain("[Body truncated at 4MB while downloading]");
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(5 * 1024 * 1024);
    // The header's claim is reported as-is; it was never used to bound the read.
    expect(contentLength).toBe(1024);
  });

  it("truncates instead of failing when the limit equals the 4MB text cap", async () => {
    const limit = 4 * 1024 * 1024;
    const limitedFetcher = createPageFetcher({
      request: requestTransport,
      resolveHost: testResolveHost,
      maxDownloadSize: limit,
    });
    const { stream, state } = endlessBody(new Uint8Array(1024 * 1024).fill(0x61), 100);
    respondWith(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );

    const { text } = await limitedFetcher.fetch("https://example.com/capped", "text");

    expect(state.produced).toBeLessThan(10);
    expect(state.cancelled).toBe(true);
    expect(text).toContain("[Body truncated at 4MB while downloading]");
  });

  it("cancels the body it refuses to read", async () => {
    const { stream, state } = endlessBody(new TextEncoder().encode("binary"), 3);
    respondWith(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "image/x-unknown" },
      }),
    );

    await expect(fetchTyped("image/x-unknown")).rejects.toThrow(
      "Unsupported content type: image/x-unknown",
    );

    // The stream may have prefetched one chunk; what matters is that it stops
    // there and that the cancel reached it.
    expect(state.produced).toBeLessThanOrEqual(1);
    expect(state.cancelled).toBe(true);
  });

  it("cancels a binary body that exceeds a configured download limit", async () => {
    const limitedFetcher = createPageFetcher({
      request: requestTransport,
      resolveHost: testResolveHost,
      maxDownloadSize: 100,
    });
    const { stream, state } = endlessBody(new TextEncoder().encode("x".repeat(60)), 3);
    respondWith(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      }),
    );

    await expect(
      fetchUrlContent("https://example.com/file", {
        format: "text",
        provider: httpProvider(),
        pageFetcher: limitedFetcher,
        interceptors: [],
      }),
    ).rejects.toThrow("Binary response exceeds the 100 bytes size limit");

    // The stream may have prefetched one chunk; what matters is that it stops
    // there and that the cancel reached it.
    expect(state.produced).toBeLessThanOrEqual(3);
    expect(state.cancelled).toBe(true);
  });

  it("leaves a body under the cap untouched and uncancelled", async () => {
    const { stream, state } = endlessBody(new TextEncoder().encode("hello "), 3);
    respondWith(new Response(stream, { status: 200, headers: { "content-type": "text/plain" } }));

    const { text } = await pageFetcher.fetch("https://example.com/small", "text");

    expect(text).toContain("hello hello hello");
    expect(text).not.toContain("Body truncated");
    expect(state.cancelled).toBe(false);
  });
});

describe("direct fetch — cancellation and release stay honest on the error path", () => {
  it("reports the size refusal, not a failure to cancel the body", async () => {
    const response = new Response("body", {
      status: 200,
      headers: { "content-type": "application/pdf", "content-length": "999999999" },
    });
    // A body whose cancel itself rejects: the caller must still learn why the
    // fetch failed, and the agent must still be released.
    Object.defineProperty(response, "body", {
      value: {
        cancel: () => Promise.reject(new Error("stream already broken")),
      },
    });
    respondWith(response);

    await expect(fetchPage("https://example.com/doc.pdf")).rejects.toThrow(
      /PDF exceeds the 20MB size limit/,
    );
    expect(disposedCalls).toHaveLength(1);
  });

  it("does not request anything when the abort lands during name resolution", async () => {
    const pendingLookup = createDeferredLookup();
    resolutions.push(() => pendingLookup.promise);
    const controller = new AbortController();
    const pending = fetchUrlContent("https://example.com/slow-dns", {
      format: "text",
      signal: controller.signal,
      provider: httpProvider(),
      interceptors: [],
    });

    controller.abort();
    pendingLookup.resolve(["93.184.216.34"]);

    await expect(pending).rejects.toThrow("This operation was aborted");
    expect(transportCalls).toHaveLength(0);
    expect(disposedCalls).toHaveLength(0);
  });
});

describe("the page fetcher — formats", () => {
  it("converts an HTML body to Markdown, links resolved", async () => {
    respondWith(html('<h1>Title</h1><p><a href="/start">Start</a></p>', "Page"));
    const { text, title } = await pageFetcher.fetch("https://example.com/deep/page", "markdown");

    expect(text).toContain("# Title");
    expect(text).toContain("[Start](https://example.com/start)");
    // The title is reported, not repeated in the body.
    expect(title).toBe("Page");
    expect(text).not.toContain("Page");
  });

  it("resolves relative Markdown links against the final URL after a redirect", async () => {
    resolutions.push(["93.184.216.34"], ["1.1.1.1"]);
    respondWith(
      new Response(null, { status: 302, headers: { location: "https://cdn.example/next/page" } }),
      html('<p><a href="/start">Start</a><a href="sibling.html">Sibling</a></p>', "Page"),
    );
    const { text } = await pageFetcher.fetch("https://example.com/start", "markdown");

    expect(text).toContain("[Start](https://cdn.example/start)");
    expect(text).toContain("[Sibling](https://cdn.example/next/sibling.html)");
    expect(text).not.toContain("[Start](https://example.com/start)");
  });

  it("returns the HTML as received for raw", async () => {
    respondWith(html("<h1>Title</h1>", "Page"));
    const { text } = await pageFetcher.fetch("https://example.com/page", "raw");

    expect(text).toBe("<html><title>Page</title><body><h1>Title</h1></body></html>");
  });

  it("converts an application/xhtml+xml body to Markdown, xmlns and all", async () => {
    respondWith(
      new Response(
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>XHTML Doc</title></head>' +
          "<body><h1>Doc</h1><p>Hello <b>world</b><br />after the break</p>" +
          '<img src="/x.png" alt="pic" /></body></html>',
        { status: 200, headers: { "content-type": "application/xhtml+xml" } },
      ),
    );
    const { text, title } = await pageFetcher.fetch("https://example.com/page", "markdown");

    // @mdream/js reads the xmlns attribute and the self-closing tags as HTML, so
    // the whole rendering is pinned rather than a substring of it.
    expect(text).toBe(
      "# Doc\n\nHello **world**  \nafter the break\n\n![pic](https://example.com/x.png)",
    );
    expect(title).toBe("XHTML Doc");
  });

  it("leaves a non-HTML body as received in every format", async () => {
    for (const format of ["text", "markdown", "raw"] as const) {
      respondWith(
        new Response('{"a":1}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      const { text } = await pageFetcher.fetch("https://example.com/api", format);
      expect(text).toBe('{"a":1}');
    }
  });
});

describe("the page fetcher — configured headers", () => {
  it("resolves headers per hop, so a redirect never inherits the original origin's", async () => {
    respondWith(
      new Response(null, { status: 302, headers: { location: "https://other.test/next" } }),
      new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const asked: string[] = [];

    await pageFetcher.fetch("https://example.com/page", "text", {
      headersFor: (origin): Readonly<Record<string, string>> => {
        asked.push(origin);
        return origin === "https://example.com" ? { "X-Only-Ex": "1" } : {};
      },
    });

    expect(asked).toEqual(["https://example.com", "https://other.test"]);
    expect(transportCalls[0]?.headers["X-Only-Ex"]).toBe("1");
    expect(transportCalls[1]?.headers["X-Only-Ex"]).toBeUndefined();
    // The request's own headers are still there.
    expect(transportCalls[1]?.headers.Accept).toContain("text/html");
  });
});
