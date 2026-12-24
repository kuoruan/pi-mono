import type {
  AgentToolResult,
  ToolRenderResultOptions,
  TruncationResult,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import { registerWebTools } from "#src/extension.ts";
import type {
  BatchFetchDetails,
  FetchItemDetails,
  FetchItemFailure,
  FetchItemSuccess,
} from "#src/fetch/tool-adapter.ts";
import type { BatchSearchDetails, BatchSearchOutcome } from "#src/tools/web-search-output.ts";

import { writeConfig } from "./support/config.ts";
import { createMockPi } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { makeTheme } from "./support/theme.ts";

const theme = makeTheme();

async function setup() {
  const { pi, captured } = createMockPi();
  await registerWebTools(pi);
  const search = captured.tools.get("web_search");
  const fetchTool = captured.tools.get("web_fetch");
  if (!search || !fetchTool) throw new Error("tools not registered");
  return { search, fetch: fetchTool };
}

/**
 * The answer tool, which only a config naming an answer provider registers.
 *
 * @returns The registered `web_answer` tool.
 */
async function setupAnswer() {
  process.env.XAI_API_KEY = "xai-key";
  writeConfig({ provider: { answer: "grok" } });
  const answer = (await registerAndCapture()).captured.tools.get("web_answer");
  if (!answer) throw new Error("web_answer not registered");
  return answer;
}

/**
 * The cached-content tool, registered when the content cache is enabled.
 *
 * @returns The registered `web_cached_content` tool.
 */
async function setupCachedContent() {
  writeConfig({ fetch: { cache: { enabled: true } } });
  const cached = (await registerAndCapture()).captured.tools.get("web_cached_content");
  if (!cached) throw new Error("web_cached_content not registered");
  return cached;
}

interface Renderable {
  render(width: number): string[];
}

function rendered(node: unknown, width = 200): string {
  return (node as Renderable)
    .render(width)
    .map((line) => stripTerminalSequences(line).trimEnd())
    .join("\n")
    .trimEnd();
}

function renderedFlat(node: unknown, width = 200): string {
  return rendered(node, width).replace(/\n\s*/g, " ");
}

function assertFits(node: unknown, width: number): string[] {
  const lines = (node as Renderable).render(width);
  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
  return lines;
}

/**
 * The render context Pi hands a row. Only `isError` changes what a result row
 * shows; the rest belongs to components this extension does not use.
 *
 * @param overrides - The field under test.
 * @returns The context with default render fields.
 */
function context(overrides: { isError?: boolean } = {}) {
  return {
    args: {},
    toolCallId: "tc",
    invalidate: () => {},
    lastComponent: undefined,
    state: undefined,
    cwd: "/tmp/pi-webbox-test-cwd",
    executionStarted: true,
    argsComplete: true,
    isPartial: false,
    expanded: false,
    showImages: false,
    isError: false,
    durationMs: undefined,
    outputPad: 0,
    ...overrides,
  };
}

function options(overrides: Partial<ToolRenderResultOptions> = {}): ToolRenderResultOptions {
  return { expanded: false, isPartial: false, ...overrides };
}

describe("web_search renderCall", () => {
  it('emits "WebSearch" label and quoted query', async () => {
    const { search } = await setup();
    const node = search.renderCall?.({ query: "ai news" }, theme, context());
    const text = rendered(node);
    expect(text).toContain("WebSearch");
    expect(text).toContain('"ai news"');
  });

  it("does not render undefined for incomplete arguments", async () => {
    const { search } = await setup();
    const text = rendered(search.renderCall?.({}, theme, context()));
    expect(text).not.toContain("undefined");
  });
});

describe("web_search renderResult", () => {
  it('returns "Searching..." while partial', async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      { content: [], details: {} },
      options({ isPartial: true }),
      theme,
      context(),
    );
    expect(rendered(node)).toContain("Searching...");
  });

  it("treats details with batch: false as a single-query result", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      { content: [], details: { batch: false, resultCount: 1, results: [] } },
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ 1 result");
  });

  it("pluralizes result count (0 → results, 1 → result, 3 → results)", async () => {
    const { search } = await setup();
    const node = (count: number) =>
      search.renderResult?.(
        { content: [], details: { resultCount: count, results: [] } },
        options(),
        theme,
        context(),
      );
    expect(rendered(node(0))).toContain("0 results");
    expect(rendered(node(1))).toContain("1 result");
    expect(rendered(node(1))).not.toContain("1 results");
    expect(rendered(node(3))).toContain("3 results");
  });

  it("collapsed view shows count only (no result titles)", async () => {
    const { search } = await setup();
    const results = [
      { title: "First", url: "https://a", snippet: "" },
      { title: "Second", url: "https://b", snippet: "" },
    ];
    const node = search.renderResult?.(
      { content: [], details: { resultCount: results.length, results } },
      options({ expanded: false }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("2 results");
    expect(text).not.toContain("First");
    expect(text).not.toContain("Second");
  });

  it("expanded view lists every returned result with its host", async () => {
    const { search } = await setup();
    const results = Array.from({ length: 4 }, (_, i) => ({
      title: `R${i + 1}`,
      url: `https://x/${i}`,
      snippet: "",
    }));
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 4, results } },
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("R1");
    expect(text).toContain("R4");
    expect(text).not.toContain("more");
  });

  it("expanded view lists all ten results the provider may return", async () => {
    const { search } = await setup();
    const results = Array.from({ length: 10 }, (_, i) => ({
      title: `Same title`,
      url: `https://site${i}.example/x`,
      snippet: "",
    }));
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 10, results } },
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    // Two results with one title are told apart by where they point.
    expect(text).toContain("site0.example");
    expect(text).toContain("site9.example");
    expect(text).not.toContain("more");
  });

  it("names the provider that answered, next to the count", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 2, backend: "brave", results: [] } },
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toContain("✓ 2 results · brave");
  });

  it("a result whose URL does not parse still renders its title", async () => {
    const { search } = await setup();
    const results = [{ title: "Broken", url: "not a url", snippet: "" }];
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 1, results } },
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("Broken");
    expect(text).not.toContain(" · ");
  });
});

describe("web_fetch renderCall", () => {
  it('emits "WebFetch" label and the URL', async () => {
    const { fetch } = await setup();
    const node = fetch.renderCall?.({ url: "https://example.com/page" }, theme, context());
    const text = rendered(node);
    expect(text).toContain("WebFetch");
    expect(text).toContain("https://example.com/page");
  });
});

describe("web_fetch renderResult", () => {
  it('returns "Fetching..." while partial', async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      { content: [], details: { url: "https://x" } },
      options({ isPartial: true }),
      theme,
      context(),
    );
    expect(rendered(node)).toContain("Fetching...");
  });

  it("collapsed: success marker only when no title/no truncation", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      { content: [{ type: "text", text: "body" }], details: { url: "https://x" } },
      options(),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("✓ Fetched");
    expect(text).not.toContain(":");
    expect(text).not.toContain("(truncated)");
  });

  it("collapsed: includes title suffix when details.title set", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "body" }],
        details: { url: "https://x", title: "My Page" },
      },
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ My Page");
  });

  it("collapsed: shows truncated when details.truncation.truncated", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "body" }],
        details: { url: "https://x", truncation: { truncated: true } },
      },
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toContain("truncated");
    expect(rendered(node)).not.toContain("(truncated)");
  });

  it("collapsed: shows both title and truncated when both present", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "body" }],
        details: { url: "https://x", title: "T", truncation: { truncated: true } },
      },
      options(),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("T");
    expect(text).toContain("truncated");
    expect(text).not.toContain("(truncated)");
  });

  it("expanded: previews the body from details, never the formatted text", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "**Fetched:** https://x\n\nbody" }],
        details: { url: "https://x", preview: { lines: ["body"], omittedLines: 0 } },
      },
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("body");
    expect(text).not.toContain("**Fetched:**");
    expect(text).not.toContain("more lines");
  });

  it("expanded: a preview-only omission says so and does not send anyone to a file", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: { url: "https://x", preview: { lines: ["line 1"], omittedLines: 9 } },
      },
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("line 1");
    expect(text).toContain("... 9 more lines (preview only)");
    expect(text).not.toContain("read tool");
  });

  it("expanded: a truncated response shows where the rest was saved", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://x",
          truncation: truncationResult(true),
          fullOutputPath: "/tmp/pi-webbox-fetch-abc/content.txt",
          preview: { lines: ["line 1"], omittedLines: 9 },
        },
      },
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("Full content: /tmp/pi-webbox-fetch-abc/content.txt");
    expect(text).not.toContain("preview only");
  });

  it("expanded: no preview in the details renders nothing extra", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      { content: [{ type: "text", text: "body" }], details: { url: "https://x" } },
      options({ expanded: true }),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ Fetched");
  });
});

function batchSearchResult(queries: BatchSearchOutcome[], details: { backend?: string } = {}) {
  return {
    content: [],
    details: {
      batch: true,
      queryCount: queries.length,
      resultCount: queries.reduce(
        (total, outcome) => total + (outcome.status === "ok" ? outcome.resultCount : 0),
        0,
      ),
      queries,
      ...details,
    } satisfies BatchSearchDetails,
  };
}

function truncationResult(truncated: boolean): TruncationResult {
  return {
    content: "",
    truncated,
    truncatedBy: truncated ? "lines" : null,
    totalLines: 1,
    totalBytes: 1,
    outputLines: 1,
    outputBytes: 1,
    lastLinePartial: false,
    firstLineExceedsLimit: false,
    maxLines: 2000,
    maxBytes: 50000,
  };
}

function fetchSuccess(overrides: Partial<FetchItemSuccess> = {}): FetchItemSuccess {
  return { ok: true, url: "https://example.com/a", ...overrides };
}

function fetchFailure(url: string, error: string): FetchItemFailure {
  return { ok: false, url, error };
}

function batchFetchResult(items: FetchItemDetails[]) {
  const successCount = items.filter((entry) => entry.ok).length;
  return {
    content: [],
    details: {
      batch: true,
      items,
      successCount,
      failureCount: items.length - successCount,
    } satisfies BatchFetchDetails,
  };
}

describe("web_search summary markers", () => {
  it("marks a single-query fallback", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      {
        content: [],
        details: {
          query: "q",
          backend: "exa",
          resultCount: 1,
          results: [{ title: "T", url: "https://x", snippet: "" }],
          fallbackUsed: true,
        },
      },
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ 1 result · exa · fallback");
  });

  it("normalizes call queries and result titles to one line", async () => {
    const { search } = await setup();
    const call = search.renderCall?.({ query: "line one\nline two" }, theme, context());
    expect(rendered(call)).toContain('"line one line two"');
    const node = search.renderResult?.(
      {
        content: [],
        details: {
          query: "q",
          backend: "brave",
          resultCount: 1,
          results: [{ title: "First\nSecond", url: "https://x", snippet: "" }],
        },
      },
      options({ expanded: true }),
      theme,
      context(),
    );
    expect(rendered(node)).toContain("• First Second");
  });
});

describe("web_search batch rendering", () => {
  it("shows a compact all-success summary with the shared provider", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult(
        [
          { query: "Deno release notes", status: "ok", backend: "brave", resultCount: 3 },
          { query: "Bun changelog", status: "ok", backend: "brave", resultCount: 4 },
        ],
        { backend: "brave" },
      ),
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ 7 results · brave");
  });

  it("omits the top-level provider when successful queries use different providers", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult([
        { query: "Deno release notes", status: "ok", backend: "brave", resultCount: 2 },
        { query: "Bun changelog", status: "ok", backend: "exa", resultCount: 1 },
      ]),
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ 3 results");
  });

  it("shows partial failure as warning and lists each query in input order", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult([
        { query: "Deno release notes", status: "ok", backend: "brave", resultCount: 3 },
        {
          query: "Bun changelog",
          status: "ok",
          backend: "exa",
          resultCount: 2,
          fallbackUsed: true,
        },
        {
          query: "offline query",
          status: "error",
          backend: "brave",
          error: "HTTP 503 Service Unavailable\nretry later",
        },
      ]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("⚠ 2/3 queries · 5 results · 1 failed");
    expect(text).toContain("  ✓ Deno release notes · 3 results · brave");
    expect(text).toContain("  ✓ Bun changelog · 2 results · exa · fallback");
    expect(text).toContain("  ✗ offline query · HTTP 503 Service Unavailable");
    expect(text).not.toContain("retry later");
  });

  it("shows the shared provider when only one successful query remains", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult(
        [
          { query: "Deno release notes", status: "ok", backend: "brave", resultCount: 3 },
          { query: "offline query", status: "error", backend: "brave", error: "HTTP 503" },
        ],
        { backend: "brave" },
      ),
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("⚠ 1/2 queries · 3 results · 1 failed · brave");
  });

  it("treats zero results as success, not warning", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult(
        [
          { query: "empty one", status: "ok", backend: "brave", resultCount: 0 },
          { query: "empty two", status: "ok", backend: "brave", resultCount: 0 },
        ],
        { backend: "brave" },
      ),
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("✓ 0 results · brave");
    expect(text).toContain("  ✓ empty one · 0 results · brave");
    expect(text).not.toContain("⚠");
  });

  it("keeps the host error path for a fully failed batch", async () => {
    const { search } = await setup();
    const failed: AgentToolResult<unknown> = {
      content: [
        {
          type: "text",
          text: 'All queries failed: "one": HTTP 503; "two": HTTP 404',
        },
      ],
      details: undefined,
      isError: true,
    };
    const node = search.renderResult?.(failed, options(), theme, context({ isError: true }));
    expect(rendered(node)).toBe('✗ All queries failed: "one": HTTP 503; "two": HTTP 404');
  });
});

describe("web_fetch batch rendering", () => {
  it("shows a compact all-success summary without the denominator", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([
        fetchSuccess({ title: "Example A", url: "https://example.com/a", backend: "http" }),
        fetchSuccess({ title: "Example B", url: "https://docs.example.com/b", backend: "http" }),
      ]),
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ Fetched · http");
  });

  it("shows partial failure as warning and lists items with short errors", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([
        fetchSuccess({ title: "Example A", url: "https://example.com/a", backend: "http" }),
        fetchSuccess({
          title: "Example B",
          url: "https://docs.example.com/b",
          backend: "jina",
          fallbackUsed: true,
        }),
        fetchFailure("https://missing.example/c", "HTTP 404 Not Found\nprovider details"),
      ]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("⚠ 2/3 fetched · 1 failed · 1 fallback");
    expect(text).toContain("  ✓ Example A · https://example.com/a · http");
    expect(text).toContain("  ✓ Example B · https://docs.example.com/b · jina · fallback");
    expect(text).toContain("  ✗ https://missing.example/c · HTTP 404 Not Found");
    expect(text).not.toContain("provider details");
  });

  it("shows a fully failed batch as error, never as success", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([
        fetchFailure("https://a.example", "HTTP 404"),
        fetchFailure("https://b.example", "HTTP 500"),
        fetchFailure("https://c.example", "HTTP 503"),
      ]),
      options(),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toBe("✗ 3 failed");
    expect(text).not.toContain("✓");
  });

  it("keeps same-domain pages distinguishable by their full URLs", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([
        fetchSuccess({ title: "Docs", url: "https://example.com/a", backend: "http" }),
        fetchSuccess({ title: "Docs", url: "https://example.com/b", backend: "http" }),
      ]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("https://example.com/a");
    expect(text).toContain("https://example.com/b");
  });

  it("shows batch markers without inventing a backend", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([
        fetchSuccess({
          url: "https://example.com/a",
          cached: true,
          truncation: truncationResult(true),
          pageCount: 1,
          savedPath: "/tmp/example/content.pdf",
        }),
      ]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("✓ Fetched · 1 cached · 1 truncated · 1 binary");
    expect(text).toContain("✓ https://example.com/a · cached · truncated · 1 page · binary");
    expect(text).not.toContain("undefined");
  });
});

describe("web_fetch summary markers", () => {
  it("shows title and markers in a stable order on a single fetch", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://example.com/a",
          title: "Example A",
          backend: "jina",
          cached: true,
          truncation: truncationResult(true),
        },
      },
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ Example A · jina · cached · truncated");
  });

  it("does not infer cached or truncated from unrelated fields", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://example.com/a",
          contentId: "cache-id",
          cached: false,
          truncation: truncationResult(false),
          preview: { lines: ["line"], omittedLines: 9 },
          fallbackUsed: false,
        },
      },
      options(),
      theme,
      context(),
    );
    const text = rendered(node);
    expect(text).toBe("✓ Fetched");
    expect(text).not.toContain("cached");
    expect(text).not.toContain("truncated");
    expect(text).not.toContain("fallback");
  });

  it("pluralizes page counts and marks binary results without repeating the path", async () => {
    const { fetch } = await setup();
    const onePage = fetch.renderResult?.(
      {
        content: [],
        details: { url: "https://example.com/a", title: "Report", backend: "jina", pageCount: 1 },
      },
      options(),
      theme,
      context(),
    );
    expect(rendered(onePage)).toContain("1 page");
    const manyPages = fetch.renderResult?.(
      {
        content: [],
        details: { url: "https://example.com/a", title: "Report", backend: "jina", pageCount: 5 },
      },
      options(),
      theme,
      context(),
    );
    expect(rendered(manyPages)).toContain("5 pages");
    const binary = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://example.com/file.pdf",
          backend: "jina",
          savedPath: "/tmp/pi-webbox-fetch-x/content.pdf",
          preview: {
            lines: ["Binary content saved to: /tmp/pi-webbox-fetch-x/content.pdf"],
            omittedLines: 0,
          },
        },
      },
      options({ expanded: true }),
      theme,
      context(),
    );
    const text = rendered(binary);
    expect(text).toContain("✓ Fetched · jina · binary");
    expect(text.match(/\/tmp\/pi-webbox-fetch-x\/content\.pdf/g)).toHaveLength(1);
  });
});

describe("batch call previews", () => {
  it("shows deduped fetch hosts and query previews when there is room", async () => {
    const { search, fetch } = await setup();
    const fetchCall = fetch.renderCall?.(
      {
        urls: [
          "https://github.com/a",
          "https://github.com/b",
          "https://docs.rs/c",
          "https://example.com/d",
          "https://nodejs.org/e",
        ],
      },
      theme,
      context(),
    );
    expect(rendered(fetchCall)).toBe("WebFetch 5 URLs · github.com, docs.rs, example.com, +1");
    const searchCall = search.renderCall?.(
      { queries: ["deno release", "bun changelog", "node lts"] },
      theme,
      context(),
    );
    expect(rendered(searchCall)).toBe('WebSearch 3 queries · "deno release", "bun changelog", +1');
  });

  it("drops the preview before the count on narrow widths", async () => {
    const { search, fetch } = await setup();
    const fetchCall = fetch.renderCall?.({ urls: ["https://github.com/a"] }, theme, context());
    const searchCall = search.renderCall?.({ queries: ["deno release notes"] }, theme, context());
    expect(rendered(fetchCall, 20)).toBe("WebFetch 1 URL");
    expect(rendered(searchCall, 20)).toBe("WebSearch 1 query");
  });
});

describe("batch summary metadata", () => {
  it("aggregates shared fetch backend and per-item markers", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([
        fetchSuccess({ url: "https://a.test", backend: "http", cached: true }),
        fetchSuccess({ url: "https://b.test", backend: "http", fallbackUsed: true }),
        fetchSuccess({
          url: "https://c.test",
          backend: "http",
          truncation: truncationResult(true),
          savedPath: "/tmp/c.bin",
        }),
      ]),
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe(
      "✓ Fetched · http · 1 fallback · 1 cached · 1 truncated · 1 binary",
    );
  });

  it("omits the backend when successful fetch items used different providers", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([
        fetchSuccess({ url: "https://a.test", backend: "http" }),
        fetchSuccess({ url: "https://b.test", backend: "jina" }),
      ]),
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✓ Fetched");
  });

  it("shows a fully failed search batch as an error summary", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult(
        [
          { query: "one", status: "error", backend: "brave", error: "HTTP 503" },
          { query: "two", status: "error", backend: "brave", error: "HTTP 404" },
        ],
        { backend: "brave" },
      ),
      options(),
      theme,
      context(),
    );
    expect(rendered(node)).toBe("✗ 2 failed · brave");
  });
});

describe("renderCall singular counts", () => {
  it("uses singular query and URL labels", async () => {
    const { search, fetch } = await setup();
    const searchCall = search.renderCall?.({ queries: ["one"] }, theme, context());
    expect(rendered(searchCall)).toContain("WebSearch 1 query");
    expect(rendered(searchCall)).not.toContain("1 queries");
    const fetchCall = fetch.renderCall?.({ urls: ["https://example.com"] }, theme, context());
    expect(rendered(fetchCall)).toContain("WebFetch 1 URL");
    expect(rendered(fetchCall)).not.toContain("1 URLs");
  });
});

describe("narrow terminal rendering", () => {
  it("keeps key summaries on one line at 40, 60, 80 and 120 columns", async () => {
    const { search, fetch } = await setup();
    const searchNode = search.renderResult?.(
      batchSearchResult([
        { query: "one", status: "ok", backend: "brave", resultCount: 3 },
        { query: "two", status: "error", backend: "brave", error: "HTTP 503" },
      ]),
      options(),
      theme,
      context(),
    );
    const fetchNode = fetch.renderResult?.(
      batchFetchResult([
        fetchFailure("https://a.example", "HTTP 404"),
        fetchFailure("https://b.example", "HTTP 500"),
      ]),
      options(),
      theme,
      context(),
    );
    for (const width of [40, 60, 80, 120]) {
      const searchLines = assertFits(searchNode, width);
      expect(searchLines).toHaveLength(1);
      expect(searchLines[0]?.trim()).toContain("⚠ 1/2 queries · 3 results · 1 failed");
      const fetchLines = assertFits(fetchNode, width);
      expect(fetchLines).toHaveLength(1);
      expect(fetchLines[0]?.trim()).toContain("✗ 2 failed");
    }
  });

  it("keeps batch search counts and drops the secondary provider first", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult(
        [
          { query: "Deno release notes", status: "ok", backend: "brave", resultCount: 3 },
          { query: "Bun changelog", status: "ok", backend: "brave", resultCount: 2 },
          { query: "offline query", status: "error", backend: "brave", error: "HTTP 503" },
        ],
        { backend: "brave" },
      ),
      options(),
      theme,
      context(),
    );
    assertFits(node, 40);
    const narrow = renderedFlat(node, 40);
    expect(narrow).toContain("⚠ 2/3 queries · 5 results · 1 failed");
    expect(narrow).not.toContain("brave");
    expect(renderedFlat(node, 60)).toContain("brave");
  });

  it("keeps single-fetch truncation before cached and provider when width is tight", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://example.com/a",
          title: "Example A",
          backend: "jina",
          cached: true,
          truncation: truncationResult(true),
        },
      },
      options(),
      theme,
      context(),
    );
    assertFits(node, 28);
    const narrow = renderedFlat(node, 28);
    expect(narrow).toContain("✓ Example A");
    expect(narrow).toContain("truncated");
    expect(narrow).not.toContain("cached");
    expect(narrow).not.toContain("jina");
    expect(renderedFlat(node, 60)).toContain("jina · cached · truncated");
  });

  it("shortens long fetch titles while keeping the truncated marker", async () => {
    const { fetch } = await setup();
    const longTitle = "A".repeat(100);
    const node = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://example.com/a",
          title: longTitle,
          backend: "jina",
          truncation: truncationResult(true),
        },
      },
      options(),
      theme,
      context(),
    );
    const lines = assertFits(node, 40);
    expect(lines).toHaveLength(1);
    const text = rendered(node, 40);
    expect(text).toMatch(/^✓ A+…/);
    expect(text).toContain("truncated");
    expect(text).not.toContain("A".repeat(30));
  });

  it("keeps the host row background intact across truncated ellipses", async () => {
    const ansiTheme = makeTheme({
      fg: (_color, text) => `\x1b[1m${text}\x1b[22m`,
    });
    const { fetch, search } = await setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://example.com/a",
          title: "A".repeat(100),
          backend: "jina",
          truncation: truncationResult(true),
        },
      },
      options(),
      ansiTheme,
      context(),
    );
    const titleLine = node?.render(40)[0] ?? "";
    expect(titleLine).toContain("…");
    expect(titleLine).not.toContain("\x1b[0m");

    const failed: AgentToolResult<unknown> = {
      content: [{ type: "text", text: "E".repeat(500) }],
      details: undefined,
      isError: true,
    };
    const hostError = search.renderResult?.(
      failed,
      options(),
      ansiTheme,
      context({ isError: true }),
    );
    const errorLine = hostError?.render(80)[0] ?? "";
    expect(errorLine).toContain("…");
    expect(errorLine).not.toContain("\x1b[0m");
  });

  it("clips long single-line errors in batch items and host error rows", async () => {
    const { search } = await setup();
    const longError = "E".repeat(500);
    const expanded = search.renderResult?.(
      batchSearchResult([{ query: "q", status: "error", backend: "brave", error: longError }]),
      options({ expanded: true }),
      theme,
      context(),
    );
    assertFits(expanded, 80);
    expect(rendered(expanded, 80)).toContain("…");
    expect(rendered(expanded, 80)).not.toContain("E".repeat(100));
    const failed: AgentToolResult<unknown> = {
      content: [{ type: "text", text: longError }],
      details: undefined,
      isError: true,
    };
    const hostError = search.renderResult?.(failed, options(), theme, context({ isError: true }));
    assertFits(hostError, 80);
    expect(rendered(hostError, 80)).toContain("…");
    expect(rendered(hostError, 80)).not.toContain("E".repeat(100));
  });

  it("respects item indentation when fitting expanded metadata", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([fetchSuccess({ title: "A", url: "https://e.co", backend: "http" })]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const lines = assertFits(node, 26);
    expect(lines).toHaveLength(2);
    expect(lines[1]?.trimEnd()).toBe("  ✓ A · https://e.co");
  });

  it("keeps a long batch-fetch title on the same line as a short URL at 40 columns", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      batchFetchResult([fetchSuccess({ title: "A".repeat(100), url: "https://e.co" })]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const lines = assertFits(node, 40);
    expect(lines).toHaveLength(2);
    const itemLine = lines[1]?.trimEnd() ?? "";
    expect(itemLine).toContain("…");
    expect(itemLine).toContain("https://e.co");
    expect(itemLine).not.toContain("A".repeat(30));
  });

  it("shows the error reason for a long query at 40 columns", async () => {
    const { search } = await setup();
    const node = search.renderResult?.(
      batchSearchResult([
        {
          query: "Q".repeat(100),
          status: "error",
          backend: "brave",
          error: "HTTP 404 Not Found",
        },
      ]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const lines = assertFits(node, 40).map((line) => stripTerminalSequences(line).trimEnd());
    expect(lines).toHaveLength(3);
    expect(lines[1]?.trim()).toMatch(/^✗ Q+…$/);
    expect(lines[2]?.trim()).toBe("HTTP 404 Not Found");
  });

  it("keeps the full batch-fetch URL and shows its error reason at 40 columns", async () => {
    const { fetch } = await setup();
    const url = `https://example.com/${"a".repeat(100)}`;
    const node = fetch.renderResult?.(
      batchFetchResult([fetchFailure(url, "HTTP 404 Not Found")]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const lines = assertFits(node, 40);
    expect(lines.some((line) => line.trim() === "HTTP 404 Not Found")).toBe(true);
    expect(lines.map((line) => line.trimEnd()).join("")).toContain(url);
  });

  it("wraps long batch-fetch URLs without losing their path", async () => {
    const { fetch } = await setup();
    const url = "https://example.com/very/long/path/to/the/page";
    const node = fetch.renderResult?.(
      batchFetchResult([fetchSuccess({ url, backend: "http" })]),
      options({ expanded: true }),
      theme,
      context(),
    );
    const lines = assertFits(node, 40);
    expect(lines.map((line) => line.trimEnd()).join("")).toContain(url);
  });

  it("uses warning and error theme colors for partial and failed rows", async () => {
    const coloredTheme = makeTheme({
      fg: (color, text) => `<${color}>${text}</${color}>`,
    });
    const { search, fetch } = await setup();
    const partialSearch = search.renderResult?.(
      batchSearchResult([
        { query: "ok", status: "ok", backend: "brave", resultCount: 1 },
        { query: "bad", status: "error", backend: "brave", error: "HTTP 503" },
      ]),
      options(),
      coloredTheme,
      context(),
    );
    expect(rendered(partialSearch)).toContain("<warning>");
    const failedFetch = fetch.renderResult?.(
      batchFetchResult([fetchFailure("https://example.com/a", "HTTP 404")]),
      options(),
      coloredTheme,
      context(),
    );
    expect(rendered(failedFetch)).toContain("<error>");
  });
});

describe("web_answer renderCall", () => {
  it('emits "WebAnswer" label and the quoted question', async () => {
    const answer = await setupAnswer();
    const node = answer.renderCall?.({ query: "who won" }, theme, context());
    const text = rendered(node);
    expect(text).toContain("WebAnswer");
    expect(text).toContain('"who won"');
  });

  it("does not render undefined for incomplete arguments", async () => {
    const answer = await setupAnswer();
    const text = rendered(answer.renderCall?.({}, theme, context()));
    expect(text).not.toContain("undefined");
  });

  it("normalizes a multiline question to one line", async () => {
    const answer = await setupAnswer();
    const node = answer.renderCall?.({ query: "line one\n  line two" }, theme, context());
    expect(rendered(node)).toBe('WebAnswer "line one line two"');
  });
});

describe("web_answer renderResult", () => {
  it('returns "Asking..." while partial', async () => {
    const answer = await setupAnswer();
    const node = answer.renderResult?.(
      { content: [], details: { query: "q", backend: "grok", citationCount: 0 } },
      options({ isPartial: true }),
      theme,
      context(),
    );
    expect(rendered(node)).toContain("Asking...");
  });

  it("shows the backend and pluralizes the source count", async () => {
    const answer = await setupAnswer();
    const node = (count: number) =>
      answer.renderResult?.(
        {
          content: [],
          details: { query: "q", backend: "grok", citationCount: count },
        },
        options(),
        theme,
        context(),
      );
    expect(rendered(node(0))).toContain("✓ Answered · grok · 0 sources");
    expect(rendered(node(1))).toContain("1 source");
    expect(rendered(node(3))).toContain("3 sources");
  });

  it("uses the success icon color but keeps the summary text in output color", async () => {
    const answer = await setupAnswer();
    const coloredTheme = makeTheme({
      fg: (color, text) => `<${color}>${text}</${color}>`,
    });
    const node = answer.renderResult?.(
      { content: [], details: { query: "q", backend: "grok", citationCount: 2 } },
      options(),
      coloredTheme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("<success>✓</success>");
    expect(text).toContain("<toolOutput>Answered</toolOutput>");
    expect(text).toContain("<muted>grok</muted>");
    expect(text).toContain("<muted>2 sources</muted>");
    expect(text).not.toContain("<success>✓ Answered</success>");
  });

  it("drops the provider before the source count when width is tight", async () => {
    const answer = await setupAnswer();
    const node = answer.renderResult?.(
      { content: [], details: { query: "q", backend: "some-long-provider", citationCount: 12 } },
      options(),
      theme,
      context(),
    );
    assertFits(node, 28);
    expect(rendered(node, 28)).toBe("✓ Answered · 12 sources");
    assertFits(node, 12);
    expect(rendered(node, 12)).toBe("✓ Answered");
  });
});

describe("web_cached_content renderCall", () => {
  it("normalizes findText to one line", async () => {
    const cached = await setupCachedContent();
    const node = cached.renderCall?.(
      { contentId: "abc", findText: "needle\n  more" },
      theme,
      context(),
    );
    expect(rendered(node)).toBe('WebCachedContent abc find "needle more"');
  });
});

describe("web_cached_content renderResult", () => {
  const details = {
    contentId: "abc",
    url: "https://example.com/page",
    totalChars: 100,
    offset: 0,
    returnedChars: 20,
    totalLines: 5,
  };

  it("shows the paged character count and pluralizes matches", async () => {
    const cached = await setupCachedContent();
    const page = cached.renderResult?.({ content: [], details }, options(), theme, context());
    expect(rendered(page)).toBe("✓ Content · 20 of 100 chars");
    for (const [matchCount, expected] of [
      [0, "0 matches"],
      [1, "1 match"],
      [2, "2 matches"],
    ] as const) {
      const found = cached.renderResult?.(
        { content: [], details: { ...details, matchCount } },
        options(),
        theme,
        context(),
      );
      expect(rendered(found)).toBe(`✓ Content · ${expected}`);
    }
  });

  it("uses the success icon color and output text color", async () => {
    const cached = await setupCachedContent();
    const coloredTheme = makeTheme({
      fg: (color, text) => `<${color}>${text}</${color}>`,
    });
    const node = cached.renderResult?.(
      { content: [], details: { ...details, matchCount: 2 } },
      options(),
      coloredTheme,
      context(),
    );
    const text = rendered(node);
    expect(text).toContain("<success>✓</success>");
    expect(text).toContain("<toolOutput>Content</toolOutput>");
    expect(text).toContain("<muted>2 matches</muted>");
  });

  it("drops the metadata when the row is too narrow", async () => {
    const cached = await setupCachedContent();
    const node = cached.renderResult?.(
      { content: [], details: { ...details, matchCount: 2 } },
      options(),
      theme,
      context(),
    );
    assertFits(node, 14);
    expect(rendered(node, 14)).toBe("✓ Content");
  });
});

describe("a failed call", () => {
  it("shows the error text and no success marker, on all three tools", async () => {
    const { search, fetch } = await setup();
    const answer = await setupAnswer();
    const failed: AgentToolResult<unknown> = {
      content: [
        { type: "text", text: 'Provider "brave" needs an API key (set BRAVE_SEARCH_API_KEY).' },
      ],
      details: undefined,
      isError: true,
    };
    for (const tool of [search, fetch, answer]) {
      const node = tool.renderResult?.(failed, options(), theme, context({ isError: true }));
      expect(rendered(node)).toBe(
        '✗ Provider "brave" needs an API key (set BRAVE_SEARCH_API_KEY).',
      );
    }
  });

  it("shows the first line only, so a long message cannot flood the row", async () => {
    const { search } = await setup();
    const failed: AgentToolResult<unknown> = {
      content: [
        { type: "text", text: 'Validation failed for tool "web_search":\n  - query: Required' },
      ],
      details: undefined,
      isError: true,
    };
    const node = search.renderResult?.(failed, options(), theme, context({ isError: true }));
    expect(rendered(node)).toBe('✗ Validation failed for tool "web_search":');
  });

  it("still says something when the error result carries no text", async () => {
    const { fetch } = await setup();
    const node = fetch.renderResult?.(
      { content: [], details: undefined, isError: true },
      options(),
      theme,
      context({ isError: true }),
    );
    expect(rendered(node)).toBe("✗ Failed");
  });
});
