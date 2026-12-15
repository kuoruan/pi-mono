import { beforeEach, describe, expect, it } from "vitest";

import type { FetchDetails } from "#src/fetch/content.ts";

import { createMockCtx, registerAndCapture, resultText, writeConfig } from "./support/index.ts";
import { resetTransport, respondWith } from "./support/transport.ts";

beforeEach(() => {
  resetTransport();
});

function makePdf(text = "Hello PDF"): Uint8Array {
  const objects: string[] = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  objects.push(
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
  );
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}

async function fetchUrl(args: Record<string, unknown>) {
  const { captured } = registerAndCapture();
  return captured.tools
    .get("web_fetch")
    ?.execute?.("tc", args, undefined as never, undefined as never, createMockCtx());
}

describe("web_fetch local PDF extraction", () => {
  it("extracts per-page text and returns PDF metadata", async () => {
    respondWith(
      new Response(makePdf("Hello PDF"), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    const r = await fetchUrl({ url: "https://example.com/doc.pdf" });
    const text = resultText(r);
    expect(text).toContain("## Page 1");
    expect(text).toContain("Hello PDF");
    expect(r?.details).toMatchObject({
      pageCount: 1,
      originalContentType: "application/pdf",
      finalUrl: "https://example.com/doc.pdf",
      contentType: "application/pdf",
    });
  });

  it("preserves PDF metadata on cached hits", async () => {
    writeConfig({ cache: { enabled: true } });
    const { captured } = registerAndCapture();
    const fetch = captured.tools.get("web_fetch");
    const run = () =>
      fetch?.execute?.(
        "tc",
        { url: "https://example.com/cached.pdf" },
        undefined as never,
        undefined as never,
        createMockCtx(),
      );
    respondWith(
      new Response(makePdf("Cached PDF"), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    const first = await run();
    const firstDetails = (first as { details: FetchDetails }).details;
    expect(firstDetails).toMatchObject({
      pageCount: 1,
      originalContentType: "application/pdf",
      finalUrl: "https://example.com/cached.pdf",
    });
    const second = await run();
    const secondDetails = (second as { details: FetchDetails }).details;
    expect(secondDetails).toMatchObject({
      cached: true,
      contentId: firstDetails.contentId,
      pageCount: 1,
      originalContentType: "application/pdf",
      finalUrl: "https://example.com/cached.pdf",
    });
  });

  it("reports the final URL after redirects", async () => {
    respondWith(
      new Response(null, {
        status: 302,
        headers: { location: "https://cdn.example.com/final.pdf" },
      }),
      new Response(makePdf("Redirected PDF"), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    const r = await fetchUrl({ url: "https://example.com/start" });
    expect((r as { details: FetchDetails }).details.finalUrl).toBe(
      "https://cdn.example.com/final.pdf",
    );
    expect(resultText(r)).toContain("Redirected PDF");
  });

  it("refuses raw format, wrong magic bytes, corrupt and image-only PDFs", async () => {
    respondWith(
      new Response(makePdf(), { status: 200, headers: { "content-type": "application/pdf" } }),
    );
    await expect(fetchUrl({ url: "https://example.com/doc.pdf", format: "raw" })).rejects.toThrow(
      /format "raw"/,
    );

    resetTransport();
    respondWith(
      new Response("not a pdf", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await expect(fetchUrl({ url: "https://example.com/doc.pdf" })).rejects.toThrow(
      /missing %PDF- signature/,
    );

    resetTransport();
    respondWith(
      new Response("%PDF-1.4 broken", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await expect(fetchUrl({ url: "https://example.com/doc.pdf" })).rejects.toThrow(
      /Failed to read PDF/,
    );

    resetTransport();
    respondWith(
      new Response(makePdf(""), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await expect(fetchUrl({ url: "https://example.com/scan.pdf" })).rejects.toThrow(
      /no extractable text.*OCR/,
    );
  });

  it("rejects PDFs over the local size limit", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    chunk.set(new TextEncoder().encode("%PDF-1.4"));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 21) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    respondWith(
      new Response(stream, { status: 200, headers: { "content-type": "application/pdf" } }),
    );
    await expect(fetchUrl({ url: "https://example.com/huge.pdf" })).rejects.toThrow(
      /exceeds the 20MB size limit/,
    );
  });
});
