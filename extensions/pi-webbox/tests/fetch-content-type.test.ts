/**
 * `classify` — the one verdict on a response's `content-type`.
 *
 * The page fetcher's gate and its HTML dispatch both act on this answer, so the
 * rules are asserted here directly: what is HTML, what is text, and what is
 * refused, including the spellings a server actually sends.
 */

import { describe, expect, it } from "vitest";

import { classify } from "#src/fetch/content-type.ts";

describe("classify", () => {
  it.each([
    "text/html",
    "TEXT/HTML",
    "text/html; charset=utf-8",
    "application/xhtml+xml",
    "Application/XHTML+XML",
    "application/xhtml+xml; charset=utf-8",
    // A `text/html` variant still carries the same document.
    "text/html-sandboxed",
  ])("treats %s as HTML", (type) => {
    expect(classify(type)).toBe("html");
  });

  it("treats an absent header as text", () => {
    expect(classify("")).toBe("text");
    expect(classify("   ")).toBe("text");
  });

  it.each([
    "text/plain",
    "text/csv; charset=utf-8",
    "application/json",
    "application/ld+json; charset=utf-8",
    "application/atom+xml",
    "application/javascript",
  ])("treats %s as text", (type) => {
    expect(classify(type)).toBe("text");
  });

  it.each(["application/pdf", "APPLICATION/PDF; charset=binary"])("treats %s as PDF", (type) => {
    expect(classify(type)).toBe("pdf");
  });

  it.each(["image/png", "video/mp4", "audio/mpeg", "application/octet-stream", "font/woff2"])(
    "treats %s as unsupported",
    (type) => {
      expect(classify(type)).toBe("unsupported");
    },
  );
});
