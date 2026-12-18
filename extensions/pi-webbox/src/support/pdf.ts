/**
 * Local PDF text extraction through unpdf.
 *
 * Keeps the dynamic import, parser setup, signature check and error mapping in
 * one place, so callers get page-marked text without depending on unpdf's error
 * shapes. unpdf reads the CJK CMaps from the installed pdfjs-dist package when
 * running in Node.js.
 */

import type { extractText, getDocumentProxy } from "unpdf";

import { errorMessage, FetchError, isAbortError } from "#src/support/errors.ts";

export const PDF_SIGNATURE = "%PDF-";

const PDF_SIGNATURE_DECODER = new TextDecoder("latin1");
// CJK radicals and compatibility ideographs only: normalizing the whole text
// would also rewrite ordinary full-width punctuation and symbols.
const CJK_RADICAL_OR_COMPATIBILITY = /[\u2E80-\u2FDF\uF900-\uFAFF\u{2F800}-\u{2FA1F}]/gu;
const PARSER_OPTIONS = {
  verbosity: 0,
  maxImageSize: 16_777_216,
  isOffscreenCanvasSupported: false,
  isImageDecoderSupported: false,
};

/** Per-page text extracted from a PDF document. */
export interface PdfTextResult {
  text: string;
  pageCount: number;
}

type Unpdf = {
  getDocumentProxy: typeof getDocumentProxy;
  extractText: typeof extractText;
};
type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

function assertPdfSignature(bytes: Uint8Array, url: string): void {
  const signature = PDF_SIGNATURE_DECODER.decode(bytes.subarray(0, PDF_SIGNATURE.length));
  if (signature !== PDF_SIGNATURE) {
    throw new FetchError(
      "unsupported-content",
      `Invalid PDF from ${url}: missing ${PDF_SIGNATURE} signature`,
    );
  }
}

async function loadUnpdf(): Promise<Unpdf> {
  try {
    return await import("unpdf");
  } catch (error) {
    throw new FetchError("provider-error", `PDF support is unavailable: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

function normalizeCjkRadicals(text: string): string {
  return text.replace(CJK_RADICAL_OR_COMPATIBILITY, (char) => char.normalize("NFKC"));
}

function formatPdfPages(pages: string[], label: string): string {
  if (pages.every((page) => page.trim() === "")) {
    throw new FetchError(
      "content-quality",
      `PDF from ${label} has no extractable text (scanned or image-only PDFs are not supported; OCR is not performed)`,
    );
  }
  return pages
    .map((page, index) => `## Page ${index + 1}\n\n${normalizeCjkRadicals(page.trim())}`)
    .join("\n\n")
    .trim();
}

function toPdfError(error: unknown, label: string): unknown {
  if (error instanceof FetchError || isAbortError(error)) return error;
  const message = errorMessage(error);
  const name = error instanceof Error ? error.name : "";
  if (name === "PasswordException" || /password/i.test(message)) {
    return new FetchError(
      "unsupported-content",
      `PDF from ${label} is encrypted or password-protected`,
      { cause: error },
    );
  }
  return new FetchError("unsupported-content", `Failed to read PDF from ${label}: ${message}`, {
    cause: error,
  });
}

async function withPdfDocument<T>(
  unpdf: Unpdf,
  bytes: Uint8Array,
  run: (pdf: PdfDocument) => Promise<T>,
): Promise<T> {
  const pdf = await unpdf.getDocumentProxy(bytes, PARSER_OPTIONS);
  try {
    return await run(pdf);
  } finally {
    await pdf.loadingTask.destroy().catch(() => {
      // Cleanup cannot mask the extraction result.
    });
  }
}

/**
 * Extracts per-page text from PDF bytes through the local parser.
 *
 * @param bytes - The downloaded PDF bytes.
 * @param url - The requested URL, for error messages.
 * @param finalUrl - The URL after redirects.
 * @param signal - Optional cancellation checked at extraction checkpoints.
 * @returns The rendered page-marked text and page count.
 */
export async function extractPdfText(
  bytes: Uint8Array,
  url: string,
  finalUrl: string = url,
  signal?: AbortSignal,
): Promise<PdfTextResult> {
  signal?.throwIfAborted();
  assertPdfSignature(bytes, url);
  const unpdf = await loadUnpdf();
  signal?.throwIfAborted();
  const label = finalUrl || url;

  try {
    return await withPdfDocument(unpdf, bytes, async (pdf) => {
      signal?.throwIfAborted();
      const extracted = await unpdf.extractText(pdf, { mergePages: false });
      signal?.throwIfAborted();
      return {
        text: formatPdfPages(extracted.text, label),
        pageCount: extracted.totalPages || extracted.text.length,
      };
    });
  } catch (error) {
    signal?.throwIfAborted();
    throw toPdfError(error, label);
  }
}
