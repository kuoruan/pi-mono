/**
 * `htmlToMarkdownBody` — the `markdown` format's conversion.
 *
 * These pin what the model receives for an HTML page: GitHub-flavoured
 * Markdown, links resolved against the page it came from, and the content area
 * rather than the site's navigation.
 */

import { describe, expect, it } from "vitest";

import { htmlToMarkdownBody } from "#src/fetch/markdown.ts";

describe("htmlToMarkdownBody", () => {
  it("turns structure into Markdown", () => {
    const markdown = htmlToMarkdownBody(
      "<h1>Title</h1><h2>Section</h2><ul><li>one</li><li>two</li></ul>" +
        "<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>" +
        "<pre><code>const x = 1;</code></pre>",
      "https://example.com/page",
    );

    expect(markdown).toContain("# Title");
    expect(markdown).toContain("## Section");
    expect(markdown).toContain("- one");
    expect(markdown).toContain("| a | b |");
    expect(markdown).toContain("const x = 1;");
  });

  it("resolves relative links against the page's origin", () => {
    const markdown = htmlToMarkdownBody(
      '<p><a href="/docs/start">Start</a></p>',
      "https://example.com/deep/page?x=1",
    );

    expect(markdown).toContain("[Start](https://example.com/docs/start)");
  });

  it("keeps the content area and drops navigation and footer", () => {
    const markdown = htmlToMarkdownBody(
      "<body><nav>menu</nav><main><h1>Content</h1></main><footer>legal</footer></body>",
      "https://example.com/",
    );

    expect(markdown).toContain("Content");
    expect(markdown).not.toContain("menu");
    expect(markdown).not.toContain("legal");
  });
});
