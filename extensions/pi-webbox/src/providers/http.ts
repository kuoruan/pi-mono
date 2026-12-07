/**
 * `http` — the built-in fetch provider: plain HTTP, then HTML-to-text.
 *
 * It exists so "use the default fetch" is something you can choose, not
 * something that happens to a slot. The pipeline itself is the page fetcher
 * (`fetch/page.ts`: host guard, redirects, content-type checks, extraction),
 * which the host lends in, and which a user module reaches as
 * `CustomFetchContext.fetchPage`.
 */

import type {
  FetchContext,
  FetchProvider,
  FetchResponse,
  PageFetcher,
  ProviderCredentials,
} from "#src/catalog/types.ts";
import { systemPageFetcher } from "#src/fetch/page.ts";

const HTTP_FETCH_PROVIDER_NAME = "http";

export const HTTP_FETCH_PROVIDER_META = {
  name: HTTP_FETCH_PROVIDER_NAME,
  label: "Built-in HTTP",
  // Nothing to declare: no key, no base URL, nothing that can be missing.
  capabilities: { search: false, fetch: true },
  create: (_creds: ProviderCredentials, pageFetcher?: PageFetcher) =>
    new HttpFetchProvider(pageFetcher),
} as const;

/** The provider adapter: it has no endpoint of its own, only the host's fetcher. */
export class HttpFetchProvider implements FetchProvider {
  readonly name = HTTP_FETCH_PROVIDER_META.name;
  readonly label = HTTP_FETCH_PROVIDER_META.label;
  readonly #fetcher;

  /** @param pageFetcher - The page fetcher this load lends; the system one when absent. */
  constructor(pageFetcher?: PageFetcher) {
    this.#fetcher = pageFetcher ?? systemPageFetcher;
  }

  /**
   * Fetches a URL over HTTP and extracts text from it.
   *
   * @param url - The URL to fetch.
   * @param raw - Return the body as-is instead of extracted text.
   * @param context - The call parameters (cancellation).
   * @returns The extracted content.
   */
  async fetch(url: string, raw: boolean, context: FetchContext): Promise<FetchResponse> {
    const { signal } = context;
    return this.#fetcher.fetch(url, raw, signal);
  }
}
