/**
 * GitHub URL parsing: what this interceptor claims, and which refs it will hand
 * to git.
 *
 * Only the shapes below are recognized. A path that does not parse — an issue
 * page, a non-code repository tab — returns `null`, so the caller falls through
 * to the ordinary fetch path instead of being answered from a clone.
 */

import { parseUrl } from "#src/support/url.ts";
import { isNullOrUndef } from "#src/support/values.ts";

const NON_CODE_SEGMENTS = new Set([
  "issues",
  "pull",
  "pulls",
  "discussions",
  "releases",
  "wiki",
  "actions",
  "settings",
  "security",
  "projects",
  "graphs",
  "compare",
  "commits",
  "tags",
  "branches",
  "stargazers",
  "watchers",
  "network",
  "forks",
  "milestone",
  "labels",
  "packages",
  "codespaces",
  "contribute",
  "community",
  "sponsors",
  "invitations",
  "notifications",
  "insights",
]);
export interface GitHubUrlInfo {
  owner: string;
  repo: string;
  ref?: string;
  refIsFullSha: boolean;
  path?: string;
  type: "root" | "blob" | "tree";
}

export interface GitHubThreadUrlInfo {
  owner: string;
  repo: string;
  kind: "issue" | "pull";
  number: number;
}

const OWNER_OR_REPO_RE = /^[A-Za-z0-9._-]+$/;
const REF_SEGMENT_RE = /^[A-Za-z0-9._@-]+$/;

/**
 * Whether a decoded URL segment is a legitimate GitHub owner/repo name.
 *
 * @param segment - The decoded path segment.
 * @returns Whether it matches GitHub's charset and is not a traversal step.
 */
function isSafeName(segment: string): boolean {
  return segment !== "." && segment !== ".." && OWNER_OR_REPO_RE.test(segment);
}

/**
 * Whether a decoded ref may be handed to git: slash-separated segments from the
 * ref charset, no traversal step, nothing git would parse as an option. A `/`
 * itself is legitimate — branch names carry it.
 *
 * @param ref - The decoded ref.
 * @returns Whether the ref is safe to pass to `gh`/`git`.
 */
function isSafeRef(ref: string): boolean {
  if (ref.startsWith("-")) return false;
  return ref
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && REF_SEGMENT_RE.test(part));
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Whether one decoded path segment can be safely joined into a repository path
 * and later placed in a GitHub API endpoint.
 *
 * @param segment - The decoded path segment.
 * @returns Whether the segment is not traversal and has no separators or controls.
 */
function hasUnsafePathChar(segment: string): boolean {
  for (const character of segment) {
    const code = character.codePointAt(0) ?? 0;
    if (
      code <= 0x1f ||
      code === 0x7f ||
      character === "/" ||
      character === "\\" ||
      character === "?" ||
      character === "#"
    ) {
      return true;
    }
  }
  return false;
}

function isSafePathSegment(segment: string): boolean {
  return segment !== "" && segment !== "." && segment !== ".." && !hasUnsafePathChar(segment);
}

/**
 * Extracts the decoded path segments of a github.com URL.
 *
 * @param url - The URL the model asked for.
 * @returns The path segments, or `null` when this is not a github.com URL.
 */
function githubPathSegments(url: string): string[] | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;
  return parsed.pathname.split("/").filter(Boolean).map(decodeSegment);
}

interface OwnerRepo {
  owner: string;
  repo: string;
}

/**
 * Reads the owner and repository names from the leading path segments.
 *
 * @param segments - The decoded path segments.
 * @returns The validated owner/repo pair, or `null` when either is unsafe.
 */
function parseOwnerRepo(segments: string[]): OwnerRepo | null {
  const [owner, repoName] = segments;
  if (isNullOrUndef(owner) || isNullOrUndef(repoName)) return null;
  const repo = repoName.replace(/\.git$/, "");
  if (!isSafeName(owner) || owner.startsWith("-") || !isSafeName(repo)) return null;
  return { owner, repo };
}

function threadKind(section: string | undefined): "issue" | "pull" | null {
  const lower = section?.toLowerCase();
  return lower === "issues" ? "issue" : lower === "pull" ? "pull" : null;
}

function parseThreadNumber(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const number = Number.parseInt(raw, 10);
  return Number.isSafeInteger(number) ? number : null;
}

/**
 * Parses a single GitHub issue or pull request URL. Lists and sub-tabs are not
 * claimed here, so they keep falling through to the ordinary fetch path.
 *
 * @param url - The URL the model asked for.
 * @returns The parsed thread target, or `null` when this is not a single issue/pull URL.
 */
export function parseGitHubThreadUrl(url: string): GitHubThreadUrlInfo | null {
  const segments = githubPathSegments(url);
  if (!segments || segments.length !== 4) return null;
  const repoInfo = parseOwnerRepo(segments);
  if (!repoInfo) return null;
  const kind = threadKind(segments[2]);
  if (!kind) return null;
  const rawNumber = segments[3];
  if (rawNumber === undefined) return null;
  const number = parseThreadNumber(rawNumber);
  if (number === null) return null;
  return { ...repoInfo, kind, number };
}

/**
 * Parses a github.com URL into the repository and the view it names.
 *
 * @param url - The URL the model asked for.
 * @returns The parsed target, or `null` when this is not a code URL this interceptor handles.
 */
export function parseGitHubUrl(url: string): GitHubUrlInfo | null {
  const segments = githubPathSegments(url);
  if (!segments) return null;
  const repoInfo = parseOwnerRepo(segments);
  if (!repoInfo) return null;

  if (NON_CODE_SEGMENTS.has(segments[2]?.toLowerCase())) return null;

  if (segments.length === 2) {
    return { ...repoInfo, refIsFullSha: false, type: "root" };
  }

  const action = segments[2];
  if (action !== "blob" && action !== "tree") return null;
  if (segments.length < 4) return null;

  const ref = segments[3];
  if (ref === undefined || !isSafeRef(ref)) return null;
  const pathParts = segments.slice(4);
  if (!pathParts.every(isSafePathSegment)) return null;
  const path = pathParts.length > 0 ? pathParts.join("/") : "";

  return {
    ...repoInfo,
    ref,
    refIsFullSha: /^[0-9a-f]{40}$/.test(ref),
    path,
    type: action,
  };
}
