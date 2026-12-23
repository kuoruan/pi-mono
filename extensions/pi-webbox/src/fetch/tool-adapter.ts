/**
 * `web_fetch` tool adapter: URL request normalization, provider/cache
 * execution, progress updates and single/batch output envelopes.
 */

import type { FetchFormat } from "#src/catalog/types.ts";
import { createFetchCache } from "#src/fetch/cache.ts";
import type { FetchDetails } from "#src/fetch/content.ts";
import { executeFetch } from "#src/fetch/engine.ts";
import { parseAndAssertHttpUrl } from "#src/fetch/url-guard.ts";
import type { ProviderCaller } from "#src/runtime/prepare.ts";
import { errorMessage } from "#src/support/errors.ts";
import type { TextContentBlock, TextToolResult } from "#src/support/result.ts";
import { isRecord } from "#src/support/values.ts";

export const MAX_BATCH_URLS = 10;

export interface FetchItemSuccess extends FetchDetails {
  ok: true;
}

export interface FetchItemFailure {
  url: string;
  ok: false;
  error: string;
}

export type FetchItemDetails = FetchItemSuccess | FetchItemFailure;

export interface BatchFetchDetails {
  batch: true;
  items: FetchItemDetails[];
  successCount: number;
  failureCount: number;
}

export type FetchToolDetails = FetchDetails | BatchFetchDetails;

export interface FetchToolParams {
  url?: unknown;
  urls?: unknown;
  format?: FetchFormat;
  fresh?: unknown;
  provider?: unknown;
}

export interface FetchToolProgress {
  content: [TextContentBlock];
  details: { url: string };
}

export type FetchToolProgressCallback = (progress: FetchToolProgress) => void;

/**
 * Whether details are the batch-fetch envelope.
 *
 * @param value - Candidate details from a tool result.
 * @returns Whether it is batch-fetch details.
 */
export function isBatchFetchDetails(value: unknown): value is BatchFetchDetails {
  return isRecord(value) && value.batch === true && Array.isArray(value.items);
}

/**
 * Whether details are the single-fetch envelope.
 *
 * @param value - Candidate details from a tool result.
 * @returns Whether it is single-fetch details.
 */
export function isFetchDetails(value: unknown): value is FetchDetails {
  return isRecord(value) && typeof value.url === "string";
}

/**
 * Whether details are either fetch envelope.
 *
 * @param value - Candidate details from a tool result.
 * @returns Whether it is a fetch details envelope.
 */
export function isFetchToolDetails(value: unknown): value is FetchToolDetails {
  return isFetchDetails(value) || isBatchFetchDetails(value);
}

type NormalizedFetchUrls = { urls: [string]; batch: false } | { urls: string[]; batch: true };

function normalizeFetchUrls(params: FetchToolParams): NormalizedFetchUrls {
  const single = typeof params.url === "string" ? params.url : undefined;
  const rawList = params.urls;
  if (single !== undefined && rawList !== undefined) {
    throw new Error("Provide either url or urls, not both.");
  }
  if (single === undefined && rawList === undefined) {
    throw new Error("Provide url or urls.");
  }
  if (rawList !== undefined) {
    if (!Array.isArray(rawList) || rawList.length === 0) {
      throw new Error("urls must contain at least one URL");
    }
    if (rawList.length > MAX_BATCH_URLS) {
      throw new Error(`urls accepts at most ${MAX_BATCH_URLS} URLs`);
    }
    const unique: string[] = [];
    for (const entry of rawList) {
      if (typeof entry !== "string" || entry.trim() === "") {
        throw new Error("urls must contain non-empty strings");
      }
      const url = entry.trim();
      if (!unique.includes(url)) unique.push(url);
    }
    return { urls: unique, batch: true };
  }
  if (single === undefined) throw new Error("Provide url or urls.");
  return { urls: [single], batch: false };
}

/**
 * Runs one `web_fetch` tool call end to end and returns its model-facing
 * envelope.
 *
 * @param caller - The load's live provider caller.
 * @param params - Raw tool parameters.
 * @param signal - Cancellation for this call.
 * @param onUpdate - Optional partial-result callback.
 * @returns Single or batch fetch tool result.
 */
export async function executeFetchTool(
  caller: ProviderCaller,
  params: FetchToolParams,
  signal: AbortSignal | undefined,
  onUpdate?: FetchToolProgressCallback,
): Promise<TextToolResult<FetchToolDetails>> {
  const format = params.format ?? "text";
  const { urls, batch } = normalizeFetchUrls(params);
  // The parameter is absent when no other provider can fetch, so the static
  // parameter type cannot promise a string here.
  const override = typeof params.provider === "string" ? params.provider : undefined;
  for (const url of urls) parseAndAssertHttpUrl(url);

  const { callConfig, chain } = caller.resolveFetchChain({ override });
  const cache = createFetchCache(caller.contentCache, callConfig);
  const fetchOptions = {
    format,
    fresh: params.fresh === true,
    signal,
    chain,
    interceptors: caller.interceptors.interceptors,
    ...(cache ? { cache } : {}),
  };

  if (!batch) {
    const [url] = urls;
    onUpdate?.({
      content: [{ type: "text", text: `Fetching ${url}...` }],
      details: { url },
    });
    const [result] = await executeFetch(urls, fetchOptions);
    if (!result) throw new Error(`No fetch result returned for ${url}`);
    if (!result.ok) throw result.error;
    return {
      content: [{ type: "text", text: result.text }],
      details: result.details,
    };
  }

  onUpdate?.({
    content: [{ type: "text", text: `Fetching ${urls.length} URLs...` }],
    details: { url: urls.join(", ") },
  });
  const results = await executeFetch(urls, fetchOptions);
  const items = results.map((result): FetchItemDetails =>
    result.ok
      ? { ...result.details, ok: true }
      : { url: result.url, ok: false, error: errorMessage(result.error) },
  );
  const successCount = items.filter((item) => item.ok).length;
  const failureCount = items.length - successCount;
  const sections = results.map((result) =>
    result.ok ? result.text : `**Fetch failed:** ${result.url}\n\n${errorMessage(result.error)}`,
  );
  const details: BatchFetchDetails = {
    batch: true,
    items,
    successCount,
    failureCount,
  };
  return {
    content: [{ type: "text", text: sections.join("\n\n---\n\n") }],
    details,
  };
}
