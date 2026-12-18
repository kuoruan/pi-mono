import { describe, expect, it } from "vitest";

import type { FetchDetails } from "#src/fetch/content.ts";
import { extractPdfText } from "#src/support/pdf.ts";

import { writeConfig } from "./support/config.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";
import { resultText } from "./support/tool-result.ts";
import { respondWith } from "./support/transport.ts";

function buildPdf(objects: string[]): Uint8Array {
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

function makePdf(text = "Hello PDF"): Uint8Array {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ]);
}

function makeCmapChinesePdf(): Uint8Array {
  // Type0 font with a predefined CMap and no embedded ToUnicode: text can only
  // be decoded when PDF.js can load Unicode CJK CMap data.
  const stream = "BT /F1 24 Tf 72 720 Td <4E2D6587> Tj ET";
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /SimSun /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /SimSun /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 7 0 R /DW 1000 >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /FontDescriptor /FontName /SimSun /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
  ]);
}

function makeRadicalChinesePdf(): Uint8Array {
  // Identity-H plus ToUnicode maps codes to Kangxi radical codepoints.
  const stream = "BT /F1 24 Tf 72 720 Td <00010002> Tj ET";
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
2 beginbfchar
<0001> <2F42>
<0002> <2F00>
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /TestCJK /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 8 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /TestCJK /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 1000 >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /FontDescriptor /FontName /TestCJK /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
    `<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`,
  ]);
}

async function fetchUrl(args: Record<string, unknown>) {
  const { captured } = await registerAndCapture();
  return captured.tools
    .get("web_fetch")
    ?.execute?.("tc", args, undefined, undefined, createMockCtx());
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

  it("extracts Chinese text through CJK CMaps", async () => {
    respondWith(
      new Response(makeCmapChinesePdf(), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    const r = await fetchUrl({ url: "https://example.com/chinese.pdf" });
    expect(resultText(r)).toContain("中文");
    expect(r?.details).toMatchObject({ pageCount: 1 });
  });

  it("normalizes Kangxi radicals and compatibility ideographs", async () => {
    respondWith(
      new Response(makeRadicalChinesePdf(), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    const r = await fetchUrl({ url: "https://example.com/radicals.pdf" });
    expect(resultText(r)).toContain("文一");
    expect(resultText(r)).not.toContain("⽂");
  });

  it("preserves PDF metadata on cached hits", async () => {
    writeConfig({ fetch: { cache: { enabled: true } } });
    const { captured } = await registerAndCapture();
    const fetch = captured.tools.get("web_fetch");
    const run = () =>
      fetch?.execute?.(
        "tc",
        { url: "https://example.com/cached.pdf" },
        undefined,
        undefined,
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

    respondWith(
      new Response("not a pdf", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await expect(fetchUrl({ url: "https://example.com/doc.pdf" })).rejects.toThrow(
      /missing %PDF- signature/,
    );

    respondWith(
      new Response("%PDF-1.4 broken", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );
    await expect(fetchUrl({ url: "https://example.com/doc.pdf" })).rejects.toThrow(
      /Failed to read PDF/,
    );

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

  it("honours an aborted signal before parsing", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      extractPdfText(makePdf(), "https://example.com/doc.pdf", undefined, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("preserves a custom abort reason raised during extraction", async () => {
    const reason = new Error("mid-parse stop");
    let checks = 0;
    let aborted = false;
    const signal = {
      get aborted() {
        return aborted;
      },
      throwIfAborted() {
        checks += 1;
        if (checks >= 3) {
          aborted = true;
          throw reason;
        }
      },
    } as AbortSignal;
    await expect(
      extractPdfText(makePdf(), "https://example.com/doc.pdf", undefined, signal),
    ).rejects.toBe(reason);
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

  it("uses the configured download limit and checks Content-Length first", async () => {
    writeConfig({ fetch: { maxDownloadSize: 100 } });
    const response = new Response("unused", {
      status: 200,
      headers: { "content-type": "application/pdf", "content-length": "101" },
    });
    Object.defineProperty(response, "body", {
      value: {
        getReader() {
          throw new Error("body should not be read");
        },
        cancel: () => Promise.resolve(),
      },
    });
    respondWith(response);
    await expect(fetchUrl({ url: "https://example.com/huge.pdf" })).rejects.toThrow(
      "PDF exceeds the 100 bytes size limit (Content-Length: 101 bytes)",
    );
  });
});
