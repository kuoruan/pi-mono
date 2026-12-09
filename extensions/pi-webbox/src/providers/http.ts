/**
 * `http` — the built-in fetch provider: plain HTTP, then extraction.
 *
 * It exists so "use the default fetch" is a choice rather than whatever an
 * unfilled slot does. The pipeline itself is the page fetcher
 * (`fetch/page.ts`: host guard, redirects, content-type checks, text or
 * Markdown extraction), which the host lends in, and which a user module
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
  // Nothing to declare: no key, no base URL, nothing that can be missing.
  capabilities: { search: false, fetch: true },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new HttpFetchProvider(creds.headers, runtime?.pageFetcher),
} as const;

/** The provider adapter: it has no endpoint of its own, only the host's fetcher. */
export class HttpFetchProvider implements FetchProvider {
  readonly name = HTTP_FETCH_PROVIDER_META.name;
  readonly label = HTTP_FETCH_PROVIDER_META.label;
  readonly #fetcher;

  /**
   * @param headers - The headers configured for this provider's targets.
   * @param pageFetcher - The page fetcher this load lends; the system one when absent.
   */
  constructor(
    private readonly headers?: ProviderHeaders,
    pageFetcher?: PageFetcher,
  ) {
    this.#fetcher = pageFetcher ?? systemPageFetcher;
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
