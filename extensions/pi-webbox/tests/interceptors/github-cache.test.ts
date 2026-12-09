/**
 * The delete decision on its own. `canDelete` is the whole predicate behind
 * `deleteOwned`, and its refusals cannot all be set up through the interceptor
 * any more: it only allocates directories inside its own root, so a replaced
 * identity or an escaping path has no end-to-end fixture left. Here each one is
 * one `lstat` plus one record.
 */

import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  canDelete,
  createCloneStore,
  type OwnedClone,
} from "#src/fetch/interceptors/github/cache.ts";

let root: string;
let victim: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pi-webbox-can-delete-"));
  victim = join(root, "clone-abc");
  mkdirSync(victim);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/**
 * A record vouching for `dir` with the identity `lstat` reports for it now.
 *
 * @param dir - The directory the record names.
 * @param rootPath - The recorded clone root.
 * @returns The record.
 */
function recordFor(dir: string, rootPath: string = root): OwnedClone {
  const stats = lstatSync(dir);
  return {
    dir,
    root: rootPath,
    identity: { dev: stats.dev, ino: stats.ino, birthtimeMs: stats.birthtimeMs },
    settled: true,
    retired: true,
  };
}

describe("canDelete", () => {
  it("allows deleting the directory it recorded", () => {
    expect(canDelete(recordFor(victim), lstatSync(victim))).toBe(true);
  });

  it("refuses a symlink even when its identity and containment both pass", () => {
    // The link points inside the root, and the record carries the *link's* own
    // dev/ino, so only the symlink check can refuse this one.
    const target = join(root, "target");
    mkdirSync(target);
    rmSync(victim, { recursive: true });
    symlinkSync(target, victim);

    expect(canDelete(recordFor(victim), lstatSync(victim))).toBe(false);
  });

  it("refuses a directory whose inode no longer matches the record", () => {
    const record = recordFor(victim);
    const stale = { ...record, identity: { ...record.identity!, ino: record.identity!.ino + 1 } };

    expect(canDelete(stale, lstatSync(victim))).toBe(false);
  });

  it("skips the birth-time axis when the record has no birth time", () => {
    const record = recordFor(victim);
    const noBirthTime = { ...record, identity: { ...record.identity!, birthtimeMs: null } };

    expect(canDelete(noBirthTime, lstatSync(victim))).toBe(true);
  });

  it("refuses a record with no identity at all", () => {
    // No evidence that the path still names what this instance created.
    const record = { ...recordFor(victim), identity: null };

    expect(canDelete(record, lstatSync(victim))).toBe(false);
  });

  it("refuses a directory whose device changed under the record", () => {
    const record = recordFor(victim);
    const moved = { ...record, identity: { ...record.identity!, dev: record.identity!.dev + 1 } };

    expect(canDelete(moved, lstatSync(victim))).toBe(false);
  });

  it("refuses a path outside the recorded root", () => {
    const otherRoot = mkdtempSync(join(tmpdir(), "pi-webbox-other-root-"));
    try {
      expect(canDelete(recordFor(victim, otherRoot), lstatSync(victim))).toBe(false);
    } finally {
      rmSync(otherRoot, { recursive: true, force: true });
    }
  });
});

describe("the clone store's cache", () => {
  it("evicts its own entry only, so a newer clone keeps the key", () => {
    const store = createCloneStore(root);
    const older = { clonePromise: Promise.resolve<string | null>(null) };
    const newer = { clonePromise: Promise.resolve<string | null>(null) };

    store.set("key", older);
    store.set("key", newer);
    store.evict("key", older);

    expect(store.get("key")).toBe(newer);

    store.evict("key", newer);
    expect(store.get("key")).toBeUndefined();
  });
});
