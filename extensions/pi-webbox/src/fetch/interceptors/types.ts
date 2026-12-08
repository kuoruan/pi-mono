import type { FetchFormat, FetchResponse } from "#src/catalog/types.ts";

/** What every interceptor is handed for one request. */
export interface InterceptorOpts {
  format: FetchFormat;
  signal?: AbortSignal;
}

// A URL specialist: it inspects the target before the provider's own fetch
// runs, returns a response if it owns the URL, otherwise null and the chain
// falls through. Cheap rejection must be the common path — unrelated URLs pay
// for `intercept` on every fetch.
export interface UrlInterceptor {
  readonly name: string;
  /**
   * Handles the request if this interceptor owns the URL.
   *
   * @param url - The URL the model asked for.
   * @param opts - The request flags: format and cancellation.
   * @returns The response, or `null` to let the chain fall through.
   */
  intercept(url: string, opts: InterceptorOpts): Promise<FetchResponse | null>;
}
