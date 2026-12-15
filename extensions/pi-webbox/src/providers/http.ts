/**
 * `http` — the built-in fetch provider: plain HTTP, then extraction.
 *
 * It is the fetch slot's default: plain HTTP through the guarded page
 * pipeline, with no key or endpoint to configure. The pipeline itself is the
 * page fetcher (`fetch/page.ts`: host guard, redirects, content-type checks,
 * text or Markdown extraction), which the host lends in and a user module
 * reaches as `CustomFetchContext.fetchPage`.
 */

import type {
  FetchContext,
  FetchFormat,
  FetchProvider,
  FetchResponse,
  PageFetcher,
  ProviderCredentials,
  ProviderHeaders,
  ProviderRuntime,
} from "#src/catalog/types.ts";
import { systemPageFetcher } from "#src/fetch/page.ts";
import { targetHeadersFor } from "#src/support/headers.ts";

const HTTP_FETCH_PROVIDER_NAME = "http";

export const HTTP_FETCH_PROVIDER_META = {
  name: HTTP_FETCH_PROVIDER_NAME,
  label: "Built-in HTTP",
  // No connection is declared: no key, no base URL, nothing that can be missing.
  capabilities: { search: false, fetch: true },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new HttpFetchProvider({ headers: creds.headers, pageFetcher: runtime?.pageFetcher }),
} as const;

/** What this adapter is constructed with: target headers and the page fetcher. */
export interface HttpFetchProviderOptions {
  headers?: ProviderHeaders;
  pageFetcher?: PageFetcher;
}

/** The provider adapter: it has no endpoint of its own, only the host's fetcher. */
export class HttpFetchProvider implements FetchProvider {
  readonly name = HTTP_FETCH_PROVIDER_META.name;
  readonly label = HTTP_FETCH_PROVIDER_META.label;
  readonly #fetcher;

  private readonly headers?: ProviderHeaders;

  constructor(options: HttpFetchProviderOptions) {
    this.headers = options.headers;
    this.#fetcher = options.pageFetcher ?? systemPageFetcher;
  }

  /**
   * Fetches a URL over HTTP and converts the body for the requested format.
   *
   * @param url - The URL to fetch.
   * @param format - `text` extracts readable text, `markdown` converts the HTML, `raw` returns the
   *   body as received.
   * @param context - The call parameters (cancellation).
   * @returns The extracted content.
   */
  async fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    return this.#fetcher.fetch(url, format, {
      signal,
      headersFor: (origin) => targetHeadersFor(this.headers, origin),
    });
  }
}
