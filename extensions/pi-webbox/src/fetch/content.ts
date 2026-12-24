/**
 * Turning one resolved fetch response into the model text and renderer
 * details: preview, truncation, spill files, binary files, and best-effort
 * cache storage.
 *
 * Dispatch, interception, fallback and batching live in `engine.ts`; this
 * module assembles a successful item.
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

import type { CachedContent } from "#src/cache/content-cache.ts";
import type { FetchFormat, FetchResponse } from "#src/catalog/types.ts";
import type { ProviderAttempt } from "#src/support/errors.ts";

import type { FetchCache } from "./cache.ts";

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
  /** The provider that produced the body; absent when an interceptor answered. */
  backend?: string;
  title?: string;
  contentType?: string;
  contentLength?: number;
  originalContentType?: string;
  pageCount?: number;
  finalUrl?: string;
  truncation?: TruncationResult;
  fullOutputPath?: string;
  /** Local temp file holding an original binary response. */
  savedPath?: string;
  preview?: FetchPreview;
  /** Opaque cache id when persistent content caching is enabled and used. */
  contentId?: string;
  /** Whether this result came from the cache. */
  cached?: boolean;
  /** One entry per provider tried when the configured slot is a chain. */
  attempts?: ProviderAttempt[];
  /** Whether a later provider in the chain served the content. */
  fallbackUsed?: boolean;
}

export interface FetchContentResult {
  text: string;
  details: FetchDetails;
}

/** What one item resolved to before result assembly. */
export interface ResolvedFetchState {
  response: FetchResponse;
  providerName?: string;
  cacheHit?: CachedContent;
  attempts?: ProviderAttempt[];
  fallbackUsed: boolean;
}

function provenanceOf(resolved: ResolvedFetchState): Partial<FetchDetails> {
  const { providerName, cacheHit, attempts, fallbackUsed } = resolved;
  return {
    ...(providerName ? { backend: providerName } : {}),
    ...(cacheHit
      ? { contentId: cacheHit.meta.contentId, cached: true, backend: cacheHit.meta.backend }
      : {}),
    ...(attempts ? { attempts, fallbackUsed } : {}),
  };
}

async function spillFullContentToTempFile(content: string): Promise<string> {
  const tempDir = await mkdtemp(join(tmpdir(), FETCH_TEMP_DIR_PREFIX));
  const tempFile = join(tempDir, FETCH_TEMP_FILE_NAME);
  await writeFile(tempFile, content, "utf8");
  return tempFile;
}

async function saveBinaryToTempFile(bytes: Uint8Array, extension: string): Promise<string> {
  const tempDir = await mkdtemp(join(tmpdir(), FETCH_TEMP_DIR_PREFIX));
  const safeExtension = /^\.[A-Za-z0-9]+$/.test(extension) ? extension : ".bin";
  const tempFile = join(tempDir, `content${safeExtension}`);
  await writeFile(tempFile, bytes, { mode: 0o600 });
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

function formatFetchHeader(
  url: string,
  title: string | undefined,
  contentType: string | undefined,
): string {
  const lines = [`**Fetched:** ${url}`];
  if (title) lines.push(`**Title:** ${title}`);
  if (contentType) lines.push(`**Content-Type:** ${contentType}`);
  return `${lines.join("\n")}\n\n`;
}

/**
 * Turns a resolved response into the model text and renderer details.
 *
 * @param url - The requested URL.
 * @param format - The call's requested format, for cache storage.
 * @param cache - Cache callbacks, when content caching is enabled.
 * @param resolved - The response and the provider/cache provenance that produced it.
 * @returns The rendered content and its details.
 */
export async function assembleFetchResult(
  url: string,
  format: FetchFormat,
  cache: FetchCache | undefined,
  resolved: ResolvedFetchState,
): Promise<FetchContentResult> {
  const {
    text: bodyText,
    title,
    contentType,
    contentLength,
    originalContentType,
    pageCount,
    finalUrl,
    binary,
  } = resolved.response;
  const provenance = provenanceOf(resolved);

  if (binary) {
    const savedPath = await saveBinaryToTempFile(binary.bytes, binary.extension);
    const notice = `Binary content saved to: ${savedPath}`;
    const details: FetchDetails = {
      url,
      contentType,
      contentLength,
      ...(finalUrl !== undefined ? { finalUrl } : {}),
      ...provenance,
      savedPath,
      preview: { lines: [notice], omittedLines: 0 },
    };
    return {
      text: formatFetchHeader(url, undefined, contentType) + notice,
      details,
    };
  }

  const truncation = truncateHead(bodyText, {
    maxLines: DEFAULT_MAX_LINES,
    maxBytes: DEFAULT_MAX_BYTES,
  });
  const details: FetchDetails = {
    url,
    title,
    contentType,
    contentLength,
    ...(originalContentType !== undefined ? { originalContentType } : {}),
    ...(pageCount !== undefined ? { pageCount } : {}),
    ...(finalUrl !== undefined ? { finalUrl } : {}),
    ...provenance,
    preview: buildPreview(bodyText),
  };

  let output = truncation.content;
  if (truncation.truncated) {
    const tempFile = await spillFullContentToTempFile(bodyText);
    details.truncation = truncation;
    details.fullOutputPath = tempFile;
    output += formatTruncationFooter(truncation, tempFile);
  }

  if (cache && !resolved.cacheHit && resolved.providerName) {
    try {
      const key = { provider: resolved.providerName, url, format };
      if (cache.isCacheable(key)) {
        const stored = await cache.store(key, resolved.response);
        if (stored) details.contentId = stored.contentId;
      }
    } catch {
      // Cache storage is best-effort: the fetched content still succeeds.
    }
  }

  return {
    text: formatFetchHeader(url, title, contentType) + output,
    details,
  };
}

function buildPreview(bodyText: string): FetchPreview {
  const lines: string[] = [];
  let omittedLines = 0;
  let start = 0;
  for (;;) {
    const end = bodyText.indexOf("\n", start);
    if (lines.length < PREVIEW_LINES) {
      lines.push(end === -1 ? bodyText.slice(start) : bodyText.slice(start, end));
    } else {
      omittedLines++;
    }
    if (end === -1) return { lines, omittedLines };
    start = end + 1;
  }
}
