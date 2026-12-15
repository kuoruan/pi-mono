/**
 * GitHub URL parsing: what this interceptor claims, and which refs it will hand
 * to git.
 *
 * Only the shapes below are recognized. A path that does not parse — an issue
 * page, a non-code repository tab — returns `null`, so the caller falls through
 * to the ordinary fetch path instead of being answered from a clone.
 */

import { parseUrl } from "#src/support/url.ts";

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

/**
 * Parses a github.com URL into the repository and the view it names.
 *
 * @param url - The URL the model asked for.
 * @returns The parsed target, or `null` when this is not a code URL this interceptor handles.
 */
/**
 * Parses a single GitHub issue or pull request URL. Lists and sub-tabs are not
 * claimed here, so they keep falling through to the ordinary fetch path.
 *
 * @param url - The URL the model asked for.
 * @returns The parsed thread target, or `null` when this is not a single issue/pull URL.
 */
export function parseGitHubThreadUrl(url: string): GitHubThreadUrlInfo | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  if (segments.length !== 4) return null;
  const owner = segments[0] as string;
  const repo = (segments[1] as string).replace(/\.git$/, "");
  if (!isSafeName(owner) || !isSafeName(repo)) return null;
  const section = segments[2]?.toLowerCase();
  const kind = section === "issues" ? "issue" : section === "pull" ? "pull" : null;
  if (!kind) return null;
  const rawNumber = segments[3] as string;
  if (!/^[1-9]\d*$/.test(rawNumber)) return null;
  const number = Number.parseInt(rawNumber, 10);
  if (!Number.isSafeInteger(number)) return null;
  return { owner, repo, kind, number };
}

export function parseGitHubUrl(url: string): GitHubUrlInfo | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;

  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;

  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  if (segments.length < 2) return null;

  const owner = segments[0] as string;
  const repo = (segments[1] as string).replace(/\.git$/, "");
  if (!isSafeName(owner) || !isSafeName(repo)) return null;

  if (NON_CODE_SEGMENTS.has(segments[2]?.toLowerCase())) return null;

  if (segments.length === 2) {
    return { owner, repo, refIsFullSha: false, type: "root" };
  }

  const action = segments[2];
  if (action !== "blob" && action !== "tree") return null;
  if (segments.length < 4) return null;

  const ref = segments[3] as string;
  if (!isSafeRef(ref)) return null;
  const refIsFullSha = /^[0-9a-f]{40}$/.test(ref);
  const pathParts = segments.slice(4);
  const path = pathParts.length > 0 ? pathParts.join("/") : "";

  return { owner, repo, ref, refIsFullSha, path, type: action as "blob" | "tree" };
}
