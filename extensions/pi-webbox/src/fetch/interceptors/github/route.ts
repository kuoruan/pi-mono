/**
 * The routing decision: given one request's facts, answer it from a clone or
 * from the GitHub API.
 *
 * Pure on purpose. "When do we clone" is the one judgment this interceptor
 * makes over and over — cache first, full SHAs never, oversized repositories
 * never — and stating it as a function with one caller keeps the
 * reasons testable without a subprocess, a filesystem or a clock. The
 * interceptor still owns *doing* the work: spawning, waiting, rendering.
 */

import { formatByteSize } from "#src/support/bytes.ts";

import type { CachedClone } from "./cache.ts";

/** Why a commit SHA cannot come from a clone, shown above the API view. */
export const SHA_VIEW_NOTE = "Note: Commit SHA URLs use the GitHub API instead of cloning.";

/**
 * Everything the decision reads. `repoSizeKB` is only consulted when
 * `needsRepoSize` said to fetch it; `null` means "unknown", which never blocks a
 * clone.
 */
export interface GitHubRouteFacts {
  /** A clone already started for this repository and ref, if any. */
  cached?: CachedClone;
  /** Whether the URL pins a full commit SHA, which no clone can answer. */
  refIsFullSha: boolean;
  /** The repository size in KB as `gh api` reported it, or `null` if unknown. */
  repoSizeKB: number | null;
  /** The configured ceiling, in bytes. */
  maxRepoSizeBytes: number;
}

/** What to do with one request. */
export type GitHubRoute =
  | { kind: "cache"; entry: CachedClone }
  | { kind: "api"; sizeNote?: string }
  | { kind: "clone" };

/**
 * Whether the decision needs the repository size first.
 *
 * Asking costs a `gh api` call, so it is asked only when nothing already
 * decides the route: an existing clone or a full SHA settles it without
 * knowing how big the repository is.
 *
 * @param facts - The request's facts, without the size.
 * @returns True when `readRepoSizeKB` should run before `planRoute`.
 */
export function needsRepoSize(facts: Omit<GitHubRouteFacts, "repoSizeKB">): boolean {
  return !facts.cached && !facts.refIsFullSha;
}

/**
 * The size note shown when a repository is too large to clone.
 *
 * @param sizeKB - The size `gh api` reported.
 * @param maxRepoSizeBytes - The configured ceiling, in bytes.
 * @returns The sentence that opens the API view.
 */
export function sizeThresholdNote(sizeKB: number, maxRepoSizeBytes: number): string {
  const sizeMB = sizeKB / 1024;
  return (
    `Note: Repository is ${Math.round(sizeMB)}MB (threshold: ${formatByteSize(maxRepoSizeBytes)}). ` +
    `Showing API-fetched content instead of a full clone. ` +
    `To work with the whole repository, clone it with git or gh and use the read/bash tools.`
  );
}

/**
 * Decides how one request is answered.
 *
 * @param facts - The request's facts, including the size when it was needed.
 * @returns The route to take, and the note to open an API view with.
 */
export function planRoute(facts: GitHubRouteFacts): GitHubRoute {
  if (facts.cached) return { kind: "cache", entry: facts.cached };
  if (facts.refIsFullSha) return { kind: "api", sizeNote: SHA_VIEW_NOTE };
  if (facts.repoSizeKB !== null) {
    if (facts.repoSizeKB * 1024 > facts.maxRepoSizeBytes) {
      return {
        kind: "api",
        sizeNote: sizeThresholdNote(facts.repoSizeKB, facts.maxRepoSizeBytes),
      };
    }
  }
  return { kind: "clone" };
}
