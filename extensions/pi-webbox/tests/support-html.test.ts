import { describe, expect, it } from "vitest";

import {
  childNodes,
  findAllByClass,
  findFirstByClass,
  getAttribute,
  getText,
  getVisibleText,
  hasClass,
  parseHtml,
} from "#src/support/html.ts";

const HTML = `
<div class="result results_links">
  <h2 class="result__title"><a class="result__a" href="https://one.example/">One &amp; <b>bold</b></a></h2>
  <p class="result__snippet">First <b>snippet</b></p>
</div>
<div class="result result--ad">
  <span class="result__a" data-kind="text">Ad</span>
</div>
<div class="result"><div class="result">Nested</div></div>
`;

describe("html helpers", () => {
  it("queries exact class tokens in document order", () => {
    const doc = parseHtml(HTML);
    expect(findAllByClass(doc.children, "result").map((node) => getText(node))).toHaveLength(4);
    expect(findAllByClass(doc.children, "result", { stopAtMatch: true })).toHaveLength(3);
  });

  it("reads attributes, children and collapsed decoded text", () => {
    const doc = parseHtml(HTML);
    const link = findFirstByClass(doc.children, "result__a");
    expect(link).toBeDefined();
    expect(getAttribute(link!, "href")).toBe("https://one.example/");
    expect(getAttribute(link!, "missing")).toBeUndefined();
    expect(getText(link!)).toBe("One & bold");
    expect(childNodes(link!)).toHaveLength(2);
    expect(hasClass(link!, "result__a")).toBe(true);
    expect(hasClass(link!, "result")).toBe(false);
    expect(findFirstByClass(doc.children, "missing")).toBeUndefined();
  });

  it("reads visible text while skipping scripts, styles and templates", () => {
    const doc = parseHtml(
      `<div>Visible <b>text</b><script>const captcha = "captcha";</script><style>.x{}</style><template>hidden</template></div>`,
    );
    expect(getVisibleText(doc)).toBe("Visible text");
  });

  it("walks deeply nested documents without recursion", () => {
    const depth = 20_000;
    const html = `${"<div>".repeat(depth)}<i class="target">x</i>${"</div>".repeat(depth)}`;
    const doc = parseHtml(html);
    expect(findAllByClass(doc.children, "target").map((node) => getText(node))).toEqual(["x"]);
  });
});
