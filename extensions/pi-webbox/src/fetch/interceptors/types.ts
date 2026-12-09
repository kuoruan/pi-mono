import type { FetchFormat, FetchResponse } from "#src/catalog/types.ts";

/**
 * What every interceptor is handed for one request: the flags the model asked
 * for, and the cancellation.
 *
 * `format` describes the call, not the interceptor's obligations — today's only
 * interceptor answers `text/plain` whatever it was asked for, and says so in its
 * reply's `contentType`. Passing it through keeps the request intact at the
 * seam, so an interceptor that can honour the format need not change the
 * signature to say so.
 */
export interface InterceptorOpts {
  format: FetchFormat;
  signal?: AbortSignal;
}

// A URL specialist: it inspects the target before the provider's own fetch
// runs, returns a response if it owns the URL, and otherwise `null`, so the
// chain falls through. Cheap rejection must be the common path — unrelated URLs
// pay for `intercept` on every fetch.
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
