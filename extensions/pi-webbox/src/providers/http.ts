/**
 * `http` — the built-in fetch provider: plain HTTP, then extraction.
 *
 * It is the fetch slot's default: plain HTTP through the guarded page
 * pipeline, with no key or endpoint to configure. The pipeline itself is the
 * page fetcher (`fetch/page.ts`: host guard, redirects, content-type checks,
 * text or Markdown extraction), which the host lends in as `FetchCallContext.fetchPage`.
 */

import type { FetchFormat, FetchResponse, ProviderDefinition } from "#src/catalog/types.ts";
import { classify } from "#src/fetch/content-type.ts";

const HTTP_FETCH_PROVIDER_NAME = "http";
const HTTP_FETCH_PROVIDER_LABEL = "Built-in HTTP";
/** Extracted HTML shorter than this fails the candidate when a fallback chain is configured. */
const SHORT_HTML_MIN_CHARS = 200;

/**
 * Flags an HTML extraction that came back too short to be useful.
 *
 * @param response - The fetched page.
 * @param request - The URL and format the call asked for.
 * @returns The failure message, or `undefined` when the page is acceptable.
 */
function shortHtmlMessage(
  response: FetchResponse,
  request: { url: string; format: FetchFormat },
): string | undefined {
  if (request.format === "raw") return undefined;
  if (classify(response.contentType ?? "").kind !== "html") return undefined;
  const length = response.text.trim().length;
  if (length >= SHORT_HTML_MIN_CHARS) return undefined;
  return `Fetch failed: extracted HTML content from ${request.url} was too short (${length} characters, minimum ${SHORT_HTML_MIN_CHARS})`;
}

export const HTTP_FETCH_PROVIDER_META = {
  name: HTTP_FETCH_PROVIDER_NAME,
  label: HTTP_FETCH_PROVIDER_LABEL,
  headers: { target: true },
  fetch: {
    /**
     * Fetches a URL over HTTP and converts the body for the requested format.
     *
     * @param url - The URL to fetch.
     * @param format - `text` extracts readable text, `markdown` converts the HTML, `raw` returns the
     *   body as received.
     * @param context - The call parameters (credentials, runtime, cancellation).
     * @returns The extracted content.
     */
    async run(url: string, format: FetchFormat, context): Promise<FetchResponse> {
      return context.fetchPage(url, { format });
    },
    quality: shortHtmlMessage,
  },
} as const satisfies ProviderDefinition;
