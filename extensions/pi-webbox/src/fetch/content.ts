/**
 * `web_fetch` content assembly — one module owns the execution order.
 *
 * The order is the contract, not an implementation detail: a URL specialist
 * (interceptor) gets first refusal, then the active fetch provider. Whatever
 * wins is truncated for the context window, and the full text is spilled to a
 * temp file when it does not fit.
 *
 * There is no third branch: "fetch a URL with plain HTTP" is the built-in `http`
 * provider (ADR 0002), so a provider's failure or cancellation is its answer
 * rather than a reason to fetch the same URL again.
 *
 * Callers pass the provider and the interceptor chain in rather than this
 * module reading config, and the provider may be handed over as a thunk:
 * resolving one can fail on a missing credential, and an interceptor must get
 * first refusal before that failure can happen. The thunk is called at most
 * once, only when a request is actually needed.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  type TruncationResult,
  truncateHead,
} from "@earendil-works/pi-coding-agent";

import type { FetchFormat, FetchProvider, FetchResponse } from "#src/catalog/types.ts";

import type { UrlInterceptor } from "./interceptors/types.ts";

const FETCH_TEMP_DIR_PREFIX = "pi-webbox-fetch-";
const FETCH_TEMP_FILE_NAME = "content.txt";

/** How much of the body a renderer may show; the model always gets the whole text. */
const PREVIEW_LINES = 15;

/** The body's opening lines, for a renderer — never the header or the footer. */
export interface FetchPreview {
  lines: readonly string[];
  /** Body lines past the preview, which the renderer only counts. */
  omittedLines: number;
}

export interface FetchDetails {
  url: string;
  title?: string;
  contentType?: string;
  contentLength?: number;
  truncation?: TruncationResult;
  fullOutputPath?: string;
  preview?: FetchPreview;
}

export interface FetchContentResult {
  text: string;
  details: FetchDetails;
}

export interface FetchContentOptions {
  format: FetchFormat;
  signal?: AbortSignal;
  /** The fetch provider, or a thunk resolving it once an interceptor declines. */
  provider: FetchProvider | (() => FetchProvider);
  interceptors: Iterable<UrlInterceptor>;
}

async function spillFullContentToTempFile(content: string): Promise<string> {
  const tempDir = await mkdtemp(join(tmpdir(), FETCH_TEMP_DIR_PREFIX));
  const tempFile = join(tempDir, FETCH_TEMP_FILE_NAME);
  await writeFile(tempFile, content, "utf8");
  return tempFile;
}

function formatTruncationFooter(truncation: TruncationResult, tempFile: string): string {
  const truncatedLines = truncation.totalLines - truncation.outputLines;
  const truncatedBytes = truncation.totalBytes - truncation.outputBytes;
  return (
    `\n\n[Content truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines` +
    ` (${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}).` +
    ` ${truncatedLines} lines (${formatSize(truncatedBytes)}) omitted.` +
    ` Full content saved to: ${tempFile}]`
  );
}

function formatFetchHeader(url: string, title: string | undefined, contentType: string): string {
  const lines = [`**Fetched:** ${url}`];
  if (title) lines.push(`**Title:** ${title}`);
  if (contentType) lines.push(`**Content-Type:** ${contentType}`);
  return `${lines.join("\n")}\n\n`;
}
/**
 * Fetches `url` through the interceptor → provider chain and returns the text
 * the tool hands to the model plus the structured details its renderer reads.
 *
 * @param url - The URL the model asked for.
 * @param opts - The provider, interceptor chain, format and cancellation.
 * @returns The rendered content and its details.
 */
export async function fetchUrlContent(
  url: string,
  opts: FetchContentOptions,
): Promise<FetchContentResult> {
  let fetchResponse: FetchResponse | undefined;

  // Resolved at most once, and only after an interceptor has declined: a
  // provider that cannot run yet must not pre-empt a URL specialist.
  let resolved: FetchProvider | undefined;
  const resolveProvider = (): FetchProvider =>
    (resolved ??= typeof opts.provider === "function" ? opts.provider() : opts.provider);

  // Step 1: URL interceptors (just GitHub) — opt-in specialists
  // that handle their own host pattern. Cheap-reject to null for unrelated
  // URLs; an empty chain (interceptor disabled) is a no-op.
  for (const interceptor of opts.interceptors) {
    const matched = await interceptor.intercept(url, { format: opts.format, signal: opts.signal });
    if (matched) {
      fetchResponse = matched;
      break;
    }
  }
  // Step 2: the selected provider owns the answer; a failure or cancellation is
  // its result, not a reason to fetch the URL again (see the module note).
  if (!fetchResponse) {
    fetchResponse = await resolveProvider().fetch(url, opts.format, { signal: opts.signal });
  }

  const { text: bodyText, title, contentType, contentLength } = fetchResponse;
  const truncation = truncateHead(bodyText, {
    maxLines: DEFAULT_MAX_LINES,
    maxBytes: DEFAULT_MAX_BYTES,
  });

  const bodyLines = bodyText.split("\n");
  const details: FetchDetails = {
    url,
    title,
    contentType,
    contentLength,
    // The renderer reads this instead of parsing the text below, so the header
    // and the footer it never shows cannot end up inside a preview.
    preview: {
      lines: bodyLines.slice(0, PREVIEW_LINES),
      omittedLines: Math.max(0, bodyLines.length - PREVIEW_LINES),
    },
  };

  let output = truncation.content;
  if (truncation.truncated) {
    const tempFile = await spillFullContentToTempFile(bodyText);
    details.truncation = truncation;
    details.fullOutputPath = tempFile;
    output += formatTruncationFooter(truncation, tempFile);
  }

  return {
    text: formatFetchHeader(url, title, contentType ?? "") + output,
    details,
  };
}
