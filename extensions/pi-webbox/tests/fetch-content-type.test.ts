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
    expect(classify(type).kind).toBe("html");
  });

  it("treats an absent header as text", () => {
    expect(classify("").kind).toBe("text");
    expect(classify("   ").kind).toBe("text");
  });

  it.each([
    "text/plain",
    "text/csv; charset=utf-8",
    "application/json",
    "application/ld+json; charset=utf-8",
    "application/atom+xml",
    "application/javascript",
  ])("treats %s as text", (type) => {
    expect(classify(type).kind).toBe("text");
  });

  it.each(["application/pdf", "APPLICATION/PDF; charset=binary"])("treats %s as PDF", (type) => {
    expect(classify(type).kind).toBe("pdf");
  });

  it.each([
    "image/png",
    "video/mp4",
    "audio/mpeg",
    "application/octet-stream",
    "font/woff2",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/csv",
    "application/vnd.oasis.opendocument.text",
  ])("treats %s as binary", (type) => {
    expect(classify(type).kind).toBe("binary");
  });

  it.each(["image/x-unknown", "application/x-custom", "model/gltf-binary"])(
    "treats %s as unsupported",
    (type) => {
      expect(classify(type).kind).toBe("unsupported");
    },
  );
});

describe("binary extensions", () => {
  it.each([
    ["image/png", ".png"],
    ["IMAGE/JPEG; quality=90", ".jpg"],
    ["image/webp", ".webp"],
    ["application/zip", ".zip"],
    ["font/woff2", ".woff2"],
    ["application/octet-stream", ".bin"],
    ["application/msword", ".doc"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"],
    ["application/vnd.ms-excel", ".xls"],
    ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"],
    ["application/vnd.ms-powerpoint", ".ppt"],
    ["application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"],
    ["application/csv", ".csv"],
    ["application/rtf", ".rtf"],
    ["application/vnd.oasis.opendocument.text", ".odt"],
  ])("maps %s to %s", (type, extension) => {
    expect(classify(type)).toEqual({ kind: "binary", extension });
  });

  it.each(["image/unknown", "application/x-custom", ""])(
    "has no binary extension for unsupported type %s",
    (type) => {
      expect(classify(type)).not.toHaveProperty("extension");
    },
  );
});
