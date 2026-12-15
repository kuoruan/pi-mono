/**
 * Typed failure categories for fetch execution.
 *
 * Fallback decisions read these categories, never message text. Errors from
 * code that has not been classified remain `provider-error`, which the
 * fallback policy treats as a provider failure; non-retryable HTTP statuses
 * are `http-error` and are never retried.
 */

export type FetchErrorCategory =
  | "cancelled"
  | "configuration"
  | "invalid-request"
  | "guard-refused"
  | "retryable-network"
  | "retryable-http"
  | "http-error"
  | "content-quality"
  | "unsupported-content"
  | "provider-error";

export interface FetchErrorOptions {
  cause?: unknown;
  provider?: string;
  status?: number;
}

/** One provider attempt in an explicit provider chain. */
export interface ProviderAttempt {
  provider: string;
  outcome: "success" | "failure";
  category?: FetchErrorCategory;
  externalRequest: boolean;
  error?: string;
}

/** An error with an explicit, machine-readable failure category. */
export class FetchError extends Error {
  readonly category: FetchErrorCategory;
  readonly provider?: string;
  readonly status?: number;

  constructor(category: FetchErrorCategory, message: string, options: FetchErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "FetchError";
    this.category = category;
    this.provider = options.provider;
    this.status = options.status;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof FetchError) return error.category === "cancelled";
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error) {
    if (error.name === "AbortError") return true;
    const code = (error as Error & { code?: unknown }).code;
    return code === "ABORT_ERR";
  }
  return false;
}

export function errorCategory(error: unknown): FetchErrorCategory {
  if (error instanceof FetchError) return error.category;
  if (isAbortError(error)) return "cancelled";
  return "provider-error";
}

export function classifyHttpStatus(status: number): FetchErrorCategory {
  if (status === 408 || status === 429 || status >= 500) return "retryable-http";
  return "http-error";
}

export function asFetchError(error: unknown, provider?: string): FetchError {
  if (error instanceof FetchError) {
    if (provider && !error.provider) {
      return new FetchError(error.category, error.message, {
        cause: error.cause,
        provider,
        status: error.status,
      });
    }
    return error;
  }
  if (isAbortError(error)) {
    return new FetchError("cancelled", errorMessage(error), { cause: error, provider });
  }
  return new FetchError("provider-error", errorMessage(error), { cause: error, provider });
}

export function isFallbackEligible(category: FetchErrorCategory): boolean {
  return (
    category === "retryable-network" ||
    category === "retryable-http" ||
    category === "content-quality" ||
    category === "provider-error"
  );
}

/**
 * Whether a failed category means the provider had already been reached with a
 * request, rather than rejected before any outbound call.
 *
 * @param category - The classified failure category.
 * @returns True when a request could have been made.
 */
export function attemptMadeRequest(category: FetchErrorCategory): boolean {
  return (
    category !== "cancelled" &&
    category !== "configuration" &&
    category !== "invalid-request" &&
    category !== "guard-refused"
  );
}

/**
 * Classifies a provider-resolution failure: building a provider that cannot run
 * is a configuration error, not a retryable provider failure.
 *
 * @param error - The error thrown while resolving or building a provider.
 * @returns A classified failure.
 */
export function resolutionError(error: unknown): FetchError {
  const failure = asFetchError(error);
  if (failure.category === "configuration" || failure.category === "cancelled") return failure;
  return new FetchError("configuration", failure.message, { cause: error });
}

export function invalidRequestError(message: string, cause?: unknown): FetchError {
  return new FetchError("invalid-request", message, { cause });
}
