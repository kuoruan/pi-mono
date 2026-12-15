/**
 * `htmlToText` and `extractTitle` — the `text` format's conversion and the
 * page title.
 *
 * These pin the pure string transformations the page fetcher applies to an HTML
 * body: which blocks are dropped, how block structure becomes line breaks, and
 * how entities and whitespace end up in what the model reads.
 */

import { describe, expect, it } from "vitest";

import { extractTitle, htmlToText } from "#src/fetch/html-text.ts";

describe("htmlToText", () => {
  it("decodes named, decimal and hex entities in one pass", () => {
    expect(htmlToText("<p>&amp;</p>")).toBe("&");
    expect(htmlToText("<p>it&#39;s &quot;quoted&quot;</p>")).toBe('it\'s "quoted"');
    expect(htmlToText("<p>&#65;&#x42;</p>")).toBe("AB");
    expect(htmlToText("<p>&copy; &mdash;</p>")).toBe("© —");
    expect(htmlToText("<p>a&nbsp;b</p>")).toBe("a b");
  });

  it("does not decode an escaped entity twice", () => {
    expect(htmlToText("<p>&amp;lt;</p>")).toBe("&lt;");
  });

  it("leaves unknown entities alone and replaces invalid numeric code points", () => {
    expect(htmlToText("<p>&bogus;</p>")).toBe("&bogus;");
    expect(htmlToText("<p>&#xD800;</p>")).toBe("\uFFFD");
    expect(htmlToText("<p>&#x110000;</p>")).toBe("\uFFFD");
  });

  it("drops script, style and noscript blocks with their contents", () => {
    const text = htmlToText(
      "<p>keep</p><script>var x = 1;</script><style>.a{}</style><noscript>no js</noscript>",
    );

    expect(text).toBe("keep");
  });

  it("turns block-level closers and breaks into line breaks", () => {
    expect(htmlToText("<div>a</div><div>b</div>")).toBe("a\n b");
    expect(htmlToText("a<br>b")).toBe("a\nb");
    expect(htmlToText("<p>a</p><h2>b</h2><li>c</li><tr>d</tr>")).toBe("a\n b\n c\n d");
  });

  it("replaces the tags that remain with a space", () => {
    expect(htmlToText("<span>a</span><b>b</b>")).toBe("a b");
  });

  it("collapses horizontal runs and blank-line runs, then trims", () => {
    expect(htmlToText("  a \t  b  ")).toBe("a b");
    expect(htmlToText("a\n\n\n\nb")).toBe("a\n\nb");
  });
});

describe("extractTitle", () => {
  it("reads a plain title", () => {
    expect(extractTitle("<html><head><title>My Page</title></head></html>")).toBe("My Page");
  });

  it("reads a title tag that carries attributes and surrounding whitespace", () => {
    expect(extractTitle('<title lang="en">\n  Docs &amp; more\n</title>')).toBe("Docs & more");
  });

  it("decodes entities in the title", () => {
    expect(extractTitle("<title>Docs &copy; 2026</title>")).toBe("Docs © 2026");
  });

  it("strips markup inside the title and trims it", () => {
    expect(extractTitle("<title> <b>Hello</b> </title>")).toBe("Hello");
  });

  it("returns undefined when the document has no title", () => {
    expect(extractTitle("<html><body>no title</body></html>")).toBeUndefined();
  });

  it("returns undefined for an empty title", () => {
    expect(extractTitle("<title>   </title>")).toBeUndefined();
  });
});
