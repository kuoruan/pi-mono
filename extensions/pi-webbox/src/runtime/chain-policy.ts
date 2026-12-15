/**
 * Shared provider-chain bookkeeping: attempt records, summaries and fallback
 * notices. Search and fetch chains choose different failure policies, but the
 * shape of what they report stays in one place.
 */

import type { FetchError, ProviderAttempt } from "#src/support/errors.ts";

/**
 * Appends a failed provider attempt to the chain's attempt list.
 *
 * @param attempts - The call's attempt list, or `undefined` when there is no fallback.
 * @param provider - The provider that failed.
 * @param failure - The classified failure.
 * @param externalRequest - Whether the failure happened after an outbound request.
 */
export function recordAttemptFailure(
  attempts: ProviderAttempt[] | undefined,
  provider: string,
  failure: FetchError,
  externalRequest: boolean,
): void {
  attempts?.push({
    provider,
    outcome: "failure",
    category: failure.category,
    externalRequest,
    error: failure.message,
  });
}

/**
 * Appends a successful provider attempt to the chain's attempt list.
 *
 * @param attempts - The call's attempt list, or `undefined` when there is no fallback.
 * @param provider - The provider that succeeded.
 * @param externalRequest - False when the result came from a cache.
 */
export function recordAttemptSuccess(
  attempts: ProviderAttempt[] | undefined,
  provider: string,
  externalRequest = true,
): void {
  attempts?.push({ provider, outcome: "success", externalRequest });
}

/**
 * Formats every failed attempt for an all-providers-failed summary.
 *
 * @param attempts - The recorded attempts.
 * @returns Semicolon-separated `provider (category): error` entries.
 */
export function attemptSummary(attempts: readonly ProviderAttempt[]): string {
  return attempts
    .map(
      (attempt) =>
        `${attempt.provider} (${attempt.category ?? "unknown"}): ${attempt.error ?? "failed"}`,
    )
    .join("; ");
}

/**
 * The Markdown notice prepended when a fallback provider served the result.
 *
 * @param kind - `Search` or `Fetch`.
 * @param attempts - The recorded attempts.
 * @param backend - The provider that served the result.
 * @returns The notice, or an empty string when no fallback succeeded.
 */
export function fallbackNotice(
  kind: "Search" | "Fetch",
  attempts: readonly ProviderAttempt[],
  backend: string,
): string {
  const failed = attempts
    .filter((attempt) => attempt.outcome === "failure")
    .map((attempt) => `${attempt.provider} (${attempt.category ?? "failed"})`)
    .join(", ");
  return `**${kind} fallback:** ${failed} failed; served by ${backend}.\n\n`;
}
