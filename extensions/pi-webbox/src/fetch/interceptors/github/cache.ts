/**
 * Cached-clone bookkeeping: the cache key, the record of what this instance
 * created, and the containment checks a write or delete goes through. Nothing
 * here spawns a subprocess.
 */

import { mkdirSync, realpathSync, type Stats } from "node:fs";
import { resolve as resolvePath, sep as pathSep } from "node:path";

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
