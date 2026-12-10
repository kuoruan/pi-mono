import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Text } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import { registerWebTools } from "#src/extension.ts";

import { createMockPi, makeTheme, registerAndCapture, writeConfig } from "./support/index.ts";

const theme = makeTheme() as unknown as Theme;

function setup() {
  const { pi, captured } = createMockPi();
  registerWebTools(pi);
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
function setupAnswer() {
  process.env.XAI_API_KEY = "xai-key";
  writeConfig({ provider: { answer: "grok" } });
  const answer = registerAndCapture().captured.tools.get("web_answer");
  if (!answer) throw new Error("web_answer not registered");
  return answer;
}

/** Pi-tui keeps a `Text`'s content private; the tests read the field to assert it. */
interface RenderedText {
  text: string;
}

function rendered(node: unknown): string {
  return (node as RenderedText).text;
}

/**
 * The render context Pi hands a row. Only `isError` changes what a result row
 * shows; the rest belongs to components this extension does not use.
 *
 * @param overrides - The field under test.
 * @returns The context, typed loosely for the renderer signature.
 */
function context(overrides: { isError?: boolean } = {}) {
  return { isError: false, ...overrides } as never;
}

describe("web_search renderCall", () => {
  it('emits "WebSearch" label and quoted query', () => {
    const { search } = setup();
    const node = search.renderCall?.({ query: "ai news" } as never, theme, context()) as Text;
    const text = rendered(node);
    expect(text).toContain("WebSearch");
    expect(text).toContain('"ai news"');
  });
});

describe("web_search renderResult", () => {
  it('returns "Searching..." while partial', () => {
    const { search } = setup();
    const node = search.renderResult?.(
      { content: [], details: {} } as never,
      { isPartial: true } as never,
      theme,
      context(),
    ) as Text;
    expect(rendered(node)).toContain("Searching...");
  });

  it("pluralizes result count (0 → results, 1 → result, 3 → results)", () => {
    const { search } = setup();
    const node = (count: number) =>
      search.renderResult?.(
        { content: [], details: { resultCount: count, results: [] } } as never,
        {} as never,
        theme,
        context(),
      ) as Text;
    expect(rendered(node(0))).toContain("0 results");
    expect(rendered(node(1))).toContain("1 result");
    expect(rendered(node(1))).not.toContain("1 results");
    expect(rendered(node(3))).toContain("3 results");
  });

  it("collapsed view shows count only (no result titles)", () => {
    const { search } = setup();
    const results = [
      { title: "First", url: "https://a", snippet: "" },
      { title: "Second", url: "https://b", snippet: "" },
    ];
    const node = search.renderResult?.(
      { content: [], details: { resultCount: results.length, results } } as never,
      { expanded: false } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("2 results");
    expect(text).not.toContain("First");
    expect(text).not.toContain("Second");
  });

  it("expanded view lists every returned result with its host", () => {
    const { search } = setup();
    const results = Array.from({ length: 4 }, (_, i) => ({
      title: `R${i + 1}`,
      url: `https://x/${i}`,
      snippet: "",
    }));
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 4, results } } as never,
      { expanded: true } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("R1");
    expect(text).toContain("R4");
    expect(text).not.toContain("more");
  });

  it("expanded view lists all ten results the provider may return", () => {
    const { search } = setup();
    const results = Array.from({ length: 10 }, (_, i) => ({
      title: `Same title`,
      url: `https://site${i}.example/x`,
      snippet: "",
    }));
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 10, results } } as never,
      { expanded: true } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    // Two results with one title are told apart by where they point.
    expect(text).toContain("site0.example");
    expect(text).toContain("site9.example");
    expect(text).not.toContain("more");
  });

  it("names the provider that answered, next to the count", () => {
    const { search } = setup();
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 2, backend: "brave", results: [] } } as never,
      {} as never,
      theme,
      context(),
    ) as Text;
    expect(rendered(node)).toContain("✓ 2 results · brave");
  });

  it("a result whose URL does not parse still renders its title", () => {
    const { search } = setup();
    const results = [{ title: "Broken", url: "not a url", snippet: "" }];
    const node = search.renderResult?.(
      { content: [], details: { resultCount: 1, results } } as never,
      { expanded: true } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("Broken");
    expect(text).not.toContain(" · ");
  });
});

describe("web_fetch renderCall", () => {
  it('emits "WebFetch" label and the URL', () => {
    const { fetch } = setup();
    const node = fetch.renderCall?.(
      { url: "https://example.com/page" } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("WebFetch");
    expect(text).toContain("https://example.com/page");
  });
});

describe("web_fetch renderResult", () => {
  it('returns "Fetching..." while partial', () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      { content: [], details: { url: "https://x" } } as never,
      { isPartial: true } as never,
      theme,
      context(),
    ) as Text;
    expect(rendered(node)).toContain("Fetching...");
  });

  it("collapsed: success marker only when no title/no truncation", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      { content: [{ type: "text", text: "body" }], details: { url: "https://x" } } as never,
      {} as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("✓ Fetched");
    expect(text).not.toContain(":");
    expect(text).not.toContain("(truncated)");
  });

  it("collapsed: includes title suffix when details.title set", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "body" }],
        details: { url: "https://x", title: "My Page" },
      } as never,
      {} as never,
      theme,
      context(),
    ) as Text;
    expect(rendered(node)).toContain(": My Page");
  });

  it("collapsed: shows (truncated) when details.truncation.truncated", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "body" }],
        details: { url: "https://x", truncation: { truncated: true } },
      } as never,
      {} as never,
      theme,
      context(),
    ) as Text;
    expect(rendered(node)).toContain("(truncated)");
  });

  it("collapsed: shows both title and (truncated) when both present", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "body" }],
        details: { url: "https://x", title: "T", truncation: { truncated: true } },
      } as never,
      {} as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain(": T");
    expect(text).toContain("(truncated)");
  });

  it("expanded: previews the body from details, never the formatted text", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      {
        content: [{ type: "text", text: "**Fetched:** https://x\n\nbody" }],
        details: { url: "https://x", preview: { lines: ["body"], omittedLines: 0 } },
      } as never,
      { expanded: true } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("body");
    expect(text).not.toContain("**Fetched:**");
    expect(text).not.toContain("more lines");
  });

  it("expanded: a preview-only omission says so and does not send anyone to a file", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: { url: "https://x", preview: { lines: ["line 1"], omittedLines: 9 } },
      } as never,
      { expanded: true } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("line 1");
    expect(text).toContain("... 9 more lines (preview only)");
    expect(text).not.toContain("read tool");
  });

  it("expanded: a truncated response shows where the rest was saved", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      {
        content: [],
        details: {
          url: "https://x",
          truncation: { truncated: true },
          fullOutputPath: "/tmp/pi-webbox-fetch-abc/content.txt",
          preview: { lines: ["line 1"], omittedLines: 9 },
        },
      } as never,
      { expanded: true } as never,
      theme,
      context(),
    ) as Text;
    const text = rendered(node);
    expect(text).toContain("Full content: /tmp/pi-webbox-fetch-abc/content.txt");
    expect(text).not.toContain("preview only");
  });

  it("expanded: no preview in the details renders nothing extra", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      { content: [{ type: "text", text: "body" }], details: { url: "https://x" } } as never,
      { expanded: true } as never,
      theme,
      context(),
    ) as Text;
    expect(rendered(node)).toBe("✓ Fetched");
  });
});

describe("web_answer renderCall", () => {
  it('emits "WebAnswer" label and the quoted question', () => {
    const answer = setupAnswer();
    const node = answer.renderCall?.({ query: "who won" } as never, theme, context()) as Text;
    const text = rendered(node);
    expect(text).toContain("WebAnswer");
    expect(text).toContain('"who won"');
  });
});

describe("web_answer renderResult", () => {
  it('returns "Asking..." while partial', () => {
    const answer = setupAnswer();
    const node = answer.renderResult?.(
      { content: [], details: { query: "q", backend: "grok", citationCount: 0 } } as never,
      { isPartial: true } as never,
      theme,
      context(),
    ) as Text;
    expect(rendered(node)).toContain("Asking...");
  });

  it("shows the backend and pluralizes the source count", () => {
    const answer = setupAnswer();
    const node = (count: number) =>
      answer.renderResult?.(
        {
          content: [],
          details: { query: "q", backend: "grok", citationCount: count },
        } as never,
        {} as never,
        theme,
        context(),
      ) as Text;
    expect(rendered(node(0))).toContain("✓ Answered · grok · 0 sources");
    expect(rendered(node(1))).toContain("1 source");
    expect(rendered(node(3))).toContain("3 sources");
  });
});

describe("a failed call", () => {
  it("shows the error text and no success marker, on all three tools", () => {
    const { search, fetch } = setup();
    const answer = setupAnswer();
    const failed = {
      content: [
        { type: "text", text: 'Provider "brave" needs an API key (set BRAVE_SEARCH_API_KEY).' },
      ],
      isError: true,
    } as never;
    for (const tool of [search, fetch, answer]) {
      const node = tool.renderResult?.(failed, {} as never, theme, context({ isError: true }));
      expect(rendered(node)).toBe(
        '✗ Provider "brave" needs an API key (set BRAVE_SEARCH_API_KEY).',
      );
    }
  });

  it("shows the first line only, so a long message cannot flood the row", () => {
    const { search } = setup();
    const failed = {
      content: [
        { type: "text", text: 'Validation failed for tool "web_search":\n  - query: Required' },
      ],
      isError: true,
    } as never;
    const node = search.renderResult?.(failed, {} as never, theme, context({ isError: true }));
    expect(rendered(node)).toBe('✗ Validation failed for tool "web_search":');
  });

  it("still says something when the error result carries no text", () => {
    const { fetch } = setup();
    const node = fetch.renderResult?.(
      { content: [], isError: true } as never,
      {} as never,
      theme,
      context({ isError: true }),
    );
    expect(rendered(node)).toBe("✗ Failed");
  });
});
