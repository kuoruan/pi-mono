/**
 * `web_fetch` content assembly — one module owns the execution order.
 *
 * The order is the contract, not an implementation detail: a URL specialist
 * (interceptor) gets first refusal, then the active fetch provider. Whatever
 * wins is truncated for the context window, and the full text is spilled to a
 * temp file when it does not fit.
 *
 * A single provider owns the answer: its failure or cancellation is the result
 * rather than a reason to fetch the same URL again. Only an explicit provider
 * chain (the configured slot array) tries further providers, and only on
 * classified, fallback-eligible failures.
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

import type { CachedContent } from "#src/cache/content-cache.ts";
import type { FetchFormat, FetchProvider, FetchResponse } from "#src/catalog/types.ts";
import {
  asFetchError,
  attemptMadeRequest,
  type FetchError,
  FetchError as FetchFailure,
  isFallbackEligible,
  type ProviderAttempt,
  resolutionError,
} from "#src/support/errors.ts";

import { classify } from "./content-type.ts";
import type { UrlInterceptor } from "./interceptors/types.ts";

const FETCH_TEMP_DIR_PREFIX = "pi-webbox-fetch-";
const FETCH_TEMP_FILE_NAME = "content.txt";
/** Local HTML shorter than this fails the candidate when a chain is configured. */
const SHORT_HTML_MIN_CHARS = 200;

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

export type FetchAttempt = ProviderAttempt;

export interface FetchFallbackCandidate {
  name: string;
  provider: () => FetchProvider;
}

export interface FetchFallbackOptions {
  candidates: FetchFallbackCandidate[];
}

export interface FetchContentResult {
  text: string;
  bodyText: string;
  details: FetchDetails;
}

export interface FetchCacheOptions {
  fresh?: boolean;
  lookup: (
    provider: string,
    url: string,
    format: FetchFormat,
  ) => Promise<CachedContent | undefined>;
  store: (input: {
    provider: string;
    url: string;
    format: FetchFormat;
    response: FetchResponse;
    bodyText: string;
    details: FetchDetails;
  }) => Promise<{ contentId: string } | undefined>;
  isCacheable: (provider: string, url: string) => boolean;
}

export interface FetchContentOptions {
  format: FetchFormat;
  signal?: AbortSignal;
  /** The fetch provider, or a thunk resolving it once an interceptor declines. */
  provider: FetchProvider | (() => FetchProvider);
  interceptors: Iterable<UrlInterceptor>;
  cache?: FetchCacheOptions;
  fallback?: FetchFallbackOptions;
}

function fallbackSummary(url: string, attempts: ProviderAttempt[]): string {
  const parts = attempts.map(
    (attempt) =>
      `${attempt.provider} (${attempt.category ?? "unknown"}): ${attempt.error ?? "failed"}`,
  );
  return `All fetch providers failed for ${url}: ${parts.join("; ")}`;
}

function shortHtmlError(url: string, length: number, minimum: number): FetchFailure {
  return new FetchFailure(
    "content-quality",
    `Fetch failed: extracted HTML content from ${url} was too short (${length} characters, minimum ${minimum})`,
  );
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
  // its result, not a reason to fetch the URL again unless the user explicitly
  // configured a fallback chain (see the module note).
  let cacheHit: CachedContent | undefined;
  let provider: FetchProvider | undefined;
  let attempts: ProviderAttempt[] | undefined;
  let fallbackUsed = false;
  if (!fetchResponse) {
    const fallback = opts.fallback;
    const candidates: Array<{ name?: string; resolve: () => FetchProvider }> = [
      {
        resolve: () => (typeof opts.provider === "function" ? opts.provider() : opts.provider),
      },
      ...(fallback?.candidates.map((candidate) => ({
        name: candidate.name,
        resolve: candidate.provider,
      })) ?? []),
    ];
    const hasFallback = fallback !== undefined && fallback.candidates.length > 0;
    attempts = hasFallback ? [] : undefined;
    let lastFailure: FetchError | undefined;
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      if (!candidate) continue;
      let currentProvider: FetchProvider;
      try {
        currentProvider = candidate.resolve();
      } catch (error) {
        // Provider resolution errors are configuration errors, not provider
        // failures: never hide them behind a fallback.
        throw resolutionError(error);
      }
      const providerName = currentProvider.name;
      const cache = opts.cache;
      if (cache && !cache.fresh && cache.isCacheable(providerName, url)) {
        cacheHit = await cache.lookup(providerName, url, opts.format);
      }
      if (cacheHit) {
        provider = currentProvider;
        fetchResponse = {
          text: cacheHit.text,
          title: cacheHit.meta.title,
          contentType: cacheHit.meta.contentType,
          contentLength: cacheHit.meta.contentLength,
          originalContentType: cacheHit.meta.originalContentType,
          pageCount: cacheHit.meta.pageCount,
          finalUrl: cacheHit.meta.finalUrl,
        };
        attempts?.push({ provider: providerName, outcome: "success", externalRequest: false });
        break;
      }
      try {
        const response = await currentProvider.fetch(url, opts.format, { signal: opts.signal });
        if (
          hasFallback &&
          currentProvider.name === "http" &&
          opts.format !== "raw" &&
          classify(response.contentType ?? "") === "html" &&
          response.text.trim().length < SHORT_HTML_MIN_CHARS
        ) {
          throw shortHtmlError(url, response.text.trim().length, SHORT_HTML_MIN_CHARS);
        }
        provider = currentProvider;
        fetchResponse = response;
        attempts?.push({ provider: providerName, outcome: "success", externalRequest: true });
        break;
      } catch (error) {
        if (!hasFallback) throw error;
        const failure = asFetchError(error, providerName);
        attempts?.push({
          provider: providerName,
          outcome: "failure",
          category: failure.category,
          externalRequest: attemptMadeRequest(failure.category),
          error: failure.message,
        });
        lastFailure = failure;
        if (!isFallbackEligible(failure.category) || index === candidates.length - 1) {
          if (hasFallback && index > 0) {
            throw new FetchFailure(failure.category, fallbackSummary(url, attempts ?? []), {
              cause: failure,
              provider: failure.provider,
              status: failure.status,
            });
          }
          throw failure;
        }
        fallbackUsed = true;
      }
    }
    if (!fetchResponse) {
      throw (
        lastFailure ?? new FetchFailure("provider-error", `No fetch provider succeeded for ${url}`)
      );
    }
  }

  const {
    text: bodyText,
    title,
    contentType,
    contentLength,
    originalContentType,
    pageCount,
    finalUrl,
  } = fetchResponse;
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
    ...(originalContentType !== undefined ? { originalContentType } : {}),
    ...(pageCount !== undefined ? { pageCount } : {}),
    ...(finalUrl !== undefined ? { finalUrl } : {}),
    ...(provider ? { backend: provider.name } : {}),
    ...(cacheHit
      ? { contentId: cacheHit.meta.contentId, cached: true, backend: cacheHit.meta.backend }
      : {}),
    ...(attempts ? { attempts, fallbackUsed } : {}),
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

  if (opts.cache && !cacheHit && provider && opts.cache.isCacheable(provider.name, url)) {
    const stored = await opts.cache.store({
      provider: provider.name,
      url,
      format: opts.format,
      response: fetchResponse,
      bodyText,
      details,
    });
    if (stored) details.contentId = stored.contentId;
  }

  return {
    text: formatFetchHeader(url, title, contentType) + output,
    bodyText,
    details,
  };
}
