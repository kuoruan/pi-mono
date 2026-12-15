/**
 * `planRoute` — when a GitHub request is answered from a clone and when from
 * the API.
 *
 * The interceptor's own suite proves each route end to end, with subprocesses
 * and a filesystem. This one proves the decision itself, so the precedence
 * between its reasons is stated in one table instead of being inferred from
 * different scenarios.
 */

import { describe, expect, it } from "vitest";

import type { CachedClone } from "#src/fetch/interceptors/github/cache.ts";
import {
  needsRepoSize,
  planRoute,
  SHA_VIEW_NOTE,
  sizeThresholdNote,
  type GitHubRouteFacts,
} from "#src/fetch/interceptors/github/route.ts";

/**
 * A cache entry that no clone ever settles.
 *
 * @returns The entry.
 */
function cachedClone(): CachedClone {
  return { clonePromise: new Promise(() => {}) };
}

/**
 * Facts for an ordinary, small request.
 *
 * @param overrides - The facts this test wants to differ.
 * @returns The complete facts.
 */
function facts(overrides: Partial<GitHubRouteFacts> = {}): GitHubRouteFacts {
  return {
    refIsFullSha: false,
    repoSizeKB: 1_024,
    maxRepoSizeBytes: 100 * 1024 * 1024,
    ...overrides,
  };
}

describe("needsRepoSize", () => {
  const base = { refIsFullSha: false, maxRepoSizeBytes: 100 * 1024 * 1024 };

  it("asks only when nothing else decides the route", () => {
    expect(needsRepoSize(base)).toBe(true);
  });

  it("does not ask when a clone is already cached", () => {
    expect(needsRepoSize({ ...base, cached: cachedClone() })).toBe(false);
  });

  it("does not ask for a full SHA, which no clone can answer", () => {
    expect(needsRepoSize({ ...base, refIsFullSha: true })).toBe(false);
  });
});

describe("planRoute", () => {
  it("joins the cached clone before anything else", () => {
    const entry = cachedClone();
    expect(planRoute(facts({ cached: entry, refIsFullSha: true }))).toEqual({
      kind: "cache",
      entry,
    });
  });

  it("answers a full SHA from the API, saying why", () => {
    expect(planRoute(facts({ refIsFullSha: true }))).toEqual({
      kind: "api",
      sizeNote: SHA_VIEW_NOTE,
    });
  });

  it("answers an oversized repository from the API, with the size note", () => {
    const route = planRoute(facts({ repoSizeKB: 400 * 1024, maxRepoSizeBytes: 100 * 1024 * 1024 }));
    expect(route).toEqual({
      kind: "api",
      sizeNote: sizeThresholdNote(400 * 1024, 100 * 1024 * 1024),
    });
  });

  it("clones at exactly the threshold, not above it", () => {
    expect(
      planRoute(facts({ repoSizeKB: 100 * 1024, maxRepoSizeBytes: 100 * 1024 * 1024 })),
    ).toEqual({
      kind: "clone",
    });
  });

  it("clones when the size is unknown", () => {
    expect(planRoute(facts({ repoSizeKB: null }))).toEqual({ kind: "clone" });
  });
});

describe("sizeThresholdNote", () => {
  it("names the size, the threshold, and the way to work with the whole repository", () => {
    const note = sizeThresholdNote(400 * 1024, 100 * 1024 * 1024);
    expect(note).toContain("400MB");
    expect(note).toContain("threshold: 100MB");
    expect(note).toContain("clone it with git or gh");
  });
});
