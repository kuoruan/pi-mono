/**
 * Cached-clone bookkeeping: the cache key, the record of what this instance
 * created, the containment checks a write or delete goes through, and the store
 * that owns them — the in-flight cache, the directories this instance created,
 * the generation a reset bumps. Nothing here spawns a subprocess.
 */

import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, type Stats } from "node:fs";
import { join, resolve as resolvePath, sep as pathSep } from "node:path";

// The filesystem identity a clone directory had at creation.
export interface DirectoryIdentity {
  dev: number;
  ino: number;
  birthtimeMs: number | null;
}

export interface CachedClone {
  clonePromise: Promise<string | null>;
}

/**
 * One clone directory this instance created, bound to its root and to the
 * filesystem identity it had at creation. Deletion goes through this record
 * only: same root, same identity, not a symlink.
 */
export interface OwnedClone {
  dir: string;
  root: string;
  /**
   * Best available evidence that the path still names the directory created
   * here. `dev`/`ino` alone are not enough — filesystems reuse inode numbers, so
   * `birthtimeMs` is an extra check against exactly that reuse. Neither is proof
   * across filesystems; the recorded root and the non-symlink check remain the
   * load-bearing parts (see `canDelete`, which `deleteOwned` runs first).
   */
  identity: DirectoryIdentity | null;
  settled: boolean;
  retired: boolean;
}

/**
 * The in-memory cache key: a tuple in JSON form, so no separator can collide
 * with an owner, repo or ref, and the remote identifier never shapes a path.
 *
 * @param owner - Repository owner.
 * @param repo - Repository name.
 * @param ref - Optional pinned ref.
 * @returns The cache key.
 */
export function cacheKey(owner: string, repo: string, ref?: string): string {
  return JSON.stringify([owner, repo, ref ?? null]);
}

/**
 * Whether `candidate` is `root` or lives under it, checked both literally and
 * after resolving symlinks.
 *
 * @param root - The cache root.
 * @param candidate - The path to check.
 * @returns Whether the path is contained.
 */
export function isInsideRoot(root: string, candidate: string): boolean {
  const resolvedRoot = resolvePath(root);
  const prefix = resolvedRoot.endsWith(pathSep) ? resolvedRoot : resolvedRoot + pathSep;
  if (!resolvePath(candidate).startsWith(prefix)) return false;
  try {
    return realpathSync(candidate).startsWith(prefix);
  } catch {
    return false; // cannot prove containment (missing, or a broken link)
  }
}

/**
 * Whether `record`'s directory may be deleted. The order of the checks is the
 * contract: a symlink is refused before identity is consulted, and identity
 * before containment, so a path swapped for a link is never judged on numbers
 * that describe the link's target.
 *
 * A `null` identity refuses the delete (nothing vouches for the path), and a
 * `null` `birthtimeMs` skips only that axis: the filesystem reported no birth
 * time, which is missing evidence rather than a mismatch.
 *
 * @param record - The record that vouches for the directory.
 * @param stats - The directory's current `lstat` result.
 * @returns Whether deleting the directory is safe.
 */
export function canDelete(record: OwnedClone, stats: Stats): boolean {
  if (stats.isSymbolicLink()) return false;
  if (
    !record.identity ||
    stats.dev !== record.identity.dev ||
    stats.ino !== record.identity.ino ||
    (record.identity.birthtimeMs !== null && stats.birthtimeMs !== record.identity.birthtimeMs)
  ) {
    return false;
  }
  return isInsideRoot(record.root, record.dir);
}

/**
 * The real cache root, created on demand. Anchoring on the real path means a
 * symlinked `clonePath` cannot redirect a write or a delete elsewhere.
 *
 * @param clonePath - The configured cache root.
 * @returns The resolved root directory.
 */
export function cloneRoot(clonePath: string): string {
  mkdirSync(clonePath, { recursive: true });
  return realpathSync(clonePath);
}

/** The in-flight clone cache and the directories this instance may delete. */
export interface CloneStore {
  /** The entry cached for a key, if one is. */
  get(key: string): CachedClone | undefined;
  /** Caches an entry under a key, replacing whatever was there. */
  set(key: string, entry: CachedClone): void;
  /** Drops a key unconditionally. */
  remove(key: string): void;
  /**
   * Drops a key only while it still holds `entry`. A clone that failed after a
   * `reset()` and a new clone took the key must not evict the new one.
   */
  evict(key: string, entry: CachedClone): void;
  /** Allocates a directory inside the cache root and records it as owned. */
  acquire(): OwnedClone | null;
  /** Marks the record's clone as finished; deletes it if it is retired. */
  settle(record: OwnedClone): void;
  /** Retires the record; its directory goes once the clone has settled. */
  retire(record: OwnedClone): void;
  /** Retires every record, deletes what it can, and starts a new generation. */
  reset(): void;
  /** Bumped by `reset()`, so a waiter can tell its clone predates it. */
  readonly generation: number;
}

/**
 * Creates the bookkeeping for one interceptor: the in-flight clones, the
 * directories it created, and the generation a waiter compares against.
 *
 * The fields of a record are the contract: `retired` says this instance wants
 * the directory gone, `settled` says its subprocess has closed, and the delete
 * happens only when every condition holds. Nothing outside this store writes them.
 *
 * @param clonePath - The configured cache root; resolved on each allocation, so
 *   loading the extension creates nothing.
 * @returns The store.
 */
export function createCloneStore(clonePath: string): CloneStore {
  const cache = new Map<string, CachedClone>();
  const owned = new Set<OwnedClone>();
  let generation = 0;

  const deleteOwned = (record: OwnedClone): void => {
    owned.delete(record);
    let stats: Stats;
    try {
      stats = lstatSync(record.dir);
    } catch {
      return; // already gone
    }
    if (!canDelete(record, stats)) return;
    try {
      rmSync(record.dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  };

  const release = (record: OwnedClone): void => {
    if (!record.settled || !record.retired) return;
    deleteOwned(record);
  };

  return {
    get: (key) => cache.get(key),
    set: (key, entry) => void cache.set(key, entry),
    remove: (key) => void cache.delete(key),
    evict: (key, entry) => {
      if (cache.get(key) === entry) cache.delete(key);
    },
    acquire: () => {
      try {
        const root = cloneRoot(clonePath);
        const dir = mkdtempSync(join(root, "clone-"));
        const stats = lstatSync(dir);
        const record: OwnedClone = {
          dir,
          root,
          identity: {
            dev: stats.dev,
            ino: stats.ino,
            // Some filesystems report no birth time; `null` means "no evidence
            // available", so that axis is skipped rather than failing the check.
            birthtimeMs: stats.birthtimeMs > 0 ? stats.birthtimeMs : null,
          },
          settled: false,
          retired: false,
        };
        owned.add(record);
        return record;
      } catch {
        return null;
      }
    },
    settle: (record) => {
      record.settled = true;
      release(record);
    },
    retire: (record) => {
      record.retired = true;
      // A no-op while the clone is still running — `settled` is false until
      // `settle`, which is exactly what keeps the directory until the
      // subprocess has closed. Not a delete in disguise.
      release(record);
    },
    reset: () => {
      generation += 1;
      for (const record of owned) {
        record.retired = true;
        release(record);
      }
      cache.clear();
    },
    get generation() {
      return generation;
    },
  };
}
