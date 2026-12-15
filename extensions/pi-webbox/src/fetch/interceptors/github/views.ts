/**
 * Local renderings of a clone: tree and directory listings, README and file
 * views, plus the binary/size heuristics they need.
 *
 * Pure filesystem reads under a path the interceptor has already proven to be
 * inside the clone root — `resolveWithinRepo` is the read-side guard, and it
 * re-checks containment after resolving symlinks.
 */

import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { extname, resolve as resolvePath, sep as pathSep } from "node:path";

import { formatSize } from "@earendil-works/pi-coding-agent";

import type { GitHubUrlInfo } from "./url.ts";

export const MAX_TREE_ENTRIES = 200;
export const MAX_INLINE_FILE_CHARS = 100_000;
/** README bytes kept inline, in either the API or the cloned route. */
const MAX_README_CHARS = 8192;

/** Bounds for the issue/PR view's conversation section. */
export const MAX_ISSUE_COMMENTS = 50;
export const MAX_ISSUE_COMMENT_CHARS = 1000;
const MAX_ISSUE_OUTPUT_CHARS = 50_000;

export interface GitHubThreadData {
  kind: "issue" | "pull";
  number: number;
  title: string;
  state: string;
  author?: string;
  createdAt?: string;
  body?: string;
  comments: Array<{ author?: string; createdAt?: string; body: string }>;
}

/**
 * Parses the JSON returned by `gh api` for an issue/pull and its comments.
 * Untrusted fields are read defensively; a malformed envelope returns `null`.
 *
 * @param issueJson - Raw JSON from `repos/<owner>/<repo>/issues/<number>`.
 * @param commentsJson - Raw JSON from the comments endpoint.
 * @returns The validated data, or `null` when the response cannot be used.
 */
export function parseGitHubThreadJson(
  issueJson: string,
  commentsJson: string,
): Omit<GitHubThreadData, "kind" | "number"> | null {
  let issue: unknown;
  let comments: unknown;
  try {
    issue = JSON.parse(issueJson);
    comments = JSON.parse(commentsJson);
  } catch {
    return null;
  }
  if (!issue || typeof issue !== "object" || !Array.isArray(comments)) return null;
  const record = issue as Record<string, unknown>;
  if (typeof record.title !== "string" || typeof record.state !== "string") return null;
  const user = record.user;
  const author =
    user && typeof user === "object" && typeof (user as Record<string, unknown>).login === "string"
      ? ((user as Record<string, unknown>).login as string)
      : undefined;
  return {
    title: record.title,
    state: record.state,
    author,
    createdAt: typeof record.created_at === "string" ? record.created_at : undefined,
    body: typeof record.body === "string" ? record.body : undefined,
    comments: comments.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const comment = entry as Record<string, unknown>;
      if (typeof comment.body !== "string") return [];
      const commentUser = comment.user;
      return [
        {
          author:
            commentUser &&
            typeof commentUser === "object" &&
            typeof (commentUser as Record<string, unknown>).login === "string"
              ? ((commentUser as Record<string, unknown>).login as string)
              : undefined,
          createdAt: typeof comment.created_at === "string" ? comment.created_at : undefined,
          body: comment.body,
        },
      ];
    }),
  };
}

/**
 * Renders an issue or pull request with bounded body and comments.
 *
 * @param data - The validated thread data.
 * @returns The Markdown view returned to the model.
 */
export function renderGitHubThread(data: GitHubThreadData): string {
  const label = data.kind === "pull" ? "Pull Request" : "Issue";
  const lines = [
    `# ${label} #${data.number}: ${data.title}`,
    "",
    `- State: ${data.state}`,
    `- Author: ${data.author ?? "unknown"}`,
    ...(data.createdAt ? [`- Created: ${data.createdAt}`] : []),
    "",
    "## Body",
    "",
    data.body?.trim() || "(no body)",
  ];
  if (data.comments.length > 0) {
    const shown = data.comments.slice(0, MAX_ISSUE_COMMENTS);
    lines.push("", `## Comments (${data.comments.length})`, "");
    for (const [index, comment] of shown.entries()) {
      const body =
        comment.body.length > MAX_ISSUE_COMMENT_CHARS
          ? `${comment.body.slice(0, MAX_ISSUE_COMMENT_CHARS)}\n[comment truncated]`
          : comment.body;
      lines.push(
        `### Comment ${index + 1}${comment.author ? ` by ${comment.author}` : ""}${comment.createdAt ? ` (${comment.createdAt})` : ""}`,
        "",
        body,
        "",
      );
    }
    if (data.comments.length > MAX_ISSUE_COMMENTS) {
      lines.push(
        `[Showing ${MAX_ISSUE_COMMENTS} of ${data.comments.length} comments; remaining comments omitted.]`,
      );
    }
  }
  const text = lines.join("\n").trim();
  return text.length > MAX_ISSUE_OUTPUT_CHARS
    ? `${text.slice(0, MAX_ISSUE_OUTPUT_CHARS)}\n\n[Issue/PR view truncated at ${MAX_ISSUE_OUTPUT_CHARS} chars]`
    : text;
}

/**
 * A cap as a note spells it ("100K"), rounded to the nearest thousand. The note
 * is therefore an approximation, not an exact character count.
 *
 * @param chars - The cap in characters.
 * @returns The short form, rounded to the nearest thousand.
 */
function limitLabel(chars: number): string {
  return `${Math.round(chars / 1000)}K`;
}

/**
 * The line most clone-derived renderings end with: it tells the model the real
 * next step (the clone is on disk) instead of a second network fetch.
 */
const EXPLORE_HINT = "Use `read` and `bash` tools at the path above to explore further.";

/**
 * Keeps an inlined file to `MAX_INLINE_FILE_CHARS`, naming where the rest is
 * when the caller knows. One cap, one note: the clone route can point at the
 * file on disk, the API route has no path to offer, and that is the only
 * difference between the messages.
 *
 * @param content - The file text.
 * @param fullPath - The path a reader can open, when the route has one.
 * @returns The text to inline, with the note when it was cut.
 */
export function truncateInlineFile(content: string, fullPath?: string): string {
  return truncatedTo(content, MAX_INLINE_FILE_CHARS, (at) =>
    fullPath
      ? `File truncated at ${at} chars. Full file: ${fullPath}`
      : `File truncated at ${at} chars`,
  );
}

/**
 * Keeps the first `limit` characters and appends a note saying what was cut —
 * the one rule behind the truncations here, so they cannot word "truncated"
 * differently.
 *
 * @param content - The text to keep.
 * @param limit - The character budget.
 * @param note - Writes the bracketed note, given the human-readable limit.
 * @returns The text, unchanged when it already fits.
 */
function truncatedTo(content: string, limit: number, note: (at: string) => string): string {
  if (content.length <= limit) return content;
  return `${content.slice(0, limit)}\n\n[${note(limitLabel(limit))}]`;
}

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".ico",
  ".webp",
  ".svg",
  ".tiff",
  ".tif",
  ".mp3",
  ".mp4",
  ".avi",
  ".mov",
  ".mkv",
  ".flv",
  ".wmv",
  ".wav",
  ".ogg",
  ".webm",
  ".flac",
  ".aac",
  ".zip",
  ".tar",
  ".gz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".zst",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".o",
  ".a",
  ".lib",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".sqlite",
  ".db",
  ".sqlite3",
  ".pyc",
  ".pyo",
  ".class",
  ".jar",
  ".war",
  ".iso",
  ".img",
  ".dmg",
]);

const NOISE_DIRS = new Set([
  "node_modules",
  "vendor",
  ".next",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
  "target",
  ".gradle",
  ".idea",
  ".vscode",
]);

/**
 * Truncates a README to the inline budget, with a marker the model can act on.
 *
 * @param content - The README text.
 * @returns The text, cut at `MAX_README_CHARS` when it is longer.
 */
export function truncateReadme(content: string): string {
  return truncatedTo(content, MAX_README_CHARS, (at) => `README truncated at ${at} chars`);
}

/**
 * Whether a file looks binary by extension or by its first bytes.
 *
 * @param filePath - The file to inspect.
 * @returns Whether the file should be described rather than read.
 */
function isBinaryFile(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return true;

  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return false;
  }
  try {
    const buf = Buffer.alloc(512);
    const bytesRead = readSync(fd, buf, 0, 512, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return true;
    }
  } catch /* c8 ignore next */ {
    return false;
  } finally {
    closeSync(fd);
  }

  return false;
}

/**
 * Resolves a URL-supplied path inside the clone, refusing anything that escapes
 * it. A read guard only: the interceptor never writes through a URL path.
 *
 * @param rootPath - The clone root.
 * @param relativePath - The decoded path from the URL.
 * @returns The absolute path, or `null` when it leaves the repository.
 */
function resolveWithinRepo(rootPath: string, relativePath: string): string | null {
  const normalizedRoot = resolvePath(rootPath);
  const candidate = resolvePath(normalizedRoot, relativePath);
  if (candidate !== normalizedRoot) {
    const rootPrefix = normalizedRoot.endsWith(pathSep) ? normalizedRoot : normalizedRoot + pathSep;
    if (!candidate.startsWith(rootPrefix)) return null;
  }
  if (!existsSync(candidate)) return candidate;
  try {
    const realRoot = realpathSync(normalizedRoot);
    const realCandidate = realpathSync(candidate);
    if (realCandidate === realRoot) return candidate;
    const realRootPrefix = realRoot.endsWith(pathSep) ? realRoot : realRoot + pathSep;
    return realCandidate.startsWith(realRootPrefix) ? candidate : null;
  } catch /* c8 ignore next */ {
    return null;
  }
}

function buildTree(rootPath: string): string {
  const entries: string[] = [];

  function walk(dir: string, relPath: string): void {
    if (entries.length >= MAX_TREE_ENTRIES) return;
    let items: string[];
    try {
      items = readdirSync(dir).toSorted();
    } catch /* c8 ignore next */ {
      return;
    }
    for (const item of items) {
      if (entries.length >= MAX_TREE_ENTRIES) return;
      if (item === ".git") continue;
      const rel = relPath ? `${relPath}/${item}` : item;
      const safePath = resolveWithinRepo(rootPath, rel);
      if (!safePath) {
        entries.push(`${rel}  [outside repo skipped]`);
        continue;
      }
      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(safePath);
      } catch /* c8 ignore next */ {
        continue;
      }
      if (stat.isDirectory()) {
        if (NOISE_DIRS.has(item)) {
          entries.push(`${rel}/  [skipped]`);
          continue;
        }
        entries.push(`${rel}/`);
        walk(safePath, rel);
      } else {
        entries.push(rel);
      }
    }
  }

  walk(rootPath, "");
  if (entries.length >= MAX_TREE_ENTRIES) {
    entries.push(`... (truncated at ${MAX_TREE_ENTRIES} entries)`);
  }
  return entries.join("\n");
}

function buildDirListing(rootPath: string, subPath: string): string {
  const targetPath = resolveWithinRepo(rootPath, subPath);
  if (!targetPath) return "(path escapes repository root)";
  const lines: string[] = [];
  let items: string[];
  try {
    items = readdirSync(targetPath).toSorted();
  } catch /* c8 ignore next */ {
    return "(directory not readable)";
  }
  for (const item of items) {
    if (item === ".git") continue;
    const rel = subPath ? `${subPath}/${item}` : item;
    const safePath = resolveWithinRepo(rootPath, rel);
    if (!safePath) {
      lines.push(`  ${item}  (outside repo)`);
      continue;
    }
    try {
      const stat = statSync(safePath);
      lines.push(stat.isDirectory() ? `  ${item}/` : `  ${item}  (${formatSize(stat.size)})`);
    } catch /* c8 ignore next */ {
      lines.push(`  ${item}  (unreadable)`);
    }
  }
  return lines.join("\n");
}

function readReadme(localPath: string): string | null {
  const candidates = ["README.md", "readme.md", "README", "README.txt", "README.rst"];
  for (const name of candidates) {
    // Same containment check every other clone-file read goes through, even
    // though these names are constants.
    const readmePath = resolveWithinRepo(localPath, name);
    if (readmePath && existsSync(readmePath)) {
      try {
        return truncateReadme(readFileSync(readmePath, "utf-8"));
      } catch {}
    }
  }
  return null;
}

/**
 * The view for a path the model asked for that the clone does not have: say so,
 * then show the repository's structure instead, which is the closest thing it
 * can still answer.
 *
 * @param path - The path as the model wrote it.
 * @param localPath - The clone's root.
 * @returns The lines, without the trailing hint the caller adds.
 */
function missingPathView(path: string, localPath: string): string[] {
  return [
    `Path \`${path}\` not found in clone. Showing repository root instead.`,
    "",
    "## Structure",
    buildTree(localPath),
  ];
}

/**
 * Renders what a cloned repository offers the model: the README plus the view
 * the URL named.
 *
 * @param localPath - The clone root.
 * @param info - The parsed GitHub URL.
 * @returns The content to hand back as a `FetchResponse`.
 */
export function generateCloneContent(localPath: string, info: GitHubUrlInfo): string {
  const lines: string[] = [];
  lines.push(`Repository cloned to: ${localPath}`);
  lines.push("");

  if (info.type === "root") {
    lines.push("## Structure");
    lines.push(buildTree(localPath));
    lines.push("");
    const readme = readReadme(localPath);
    if (readme) {
      lines.push("## README.md");
      lines.push(readme);
      lines.push("");
    }
    lines.push(EXPLORE_HINT);
    return lines.join("\n");
  }

  if (info.type === "tree") {
    const dirPath = info.path || "";
    const fullDirPath = resolveWithinRepo(localPath, dirPath);
    if (!fullDirPath || !existsSync(fullDirPath)) {
      lines.push(...missingPathView(dirPath, localPath));
    } else {
      lines.push(`## ${dirPath || "/"}`);
      lines.push(buildDirListing(localPath, dirPath));
    }
    lines.push("");
    lines.push(EXPLORE_HINT);
    return lines.join("\n");
  }

  // blob
  const filePath = info.path || "";
  const fullFilePath = resolveWithinRepo(localPath, filePath);
  if (!fullFilePath || !existsSync(fullFilePath)) {
    lines.push(...missingPathView(filePath, localPath));
    lines.push("");
    lines.push(EXPLORE_HINT);
    return lines.join("\n");
  }

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(fullFilePath);
  } catch (err) /* c8 ignore next */ {
    const message = err instanceof Error ? err.message : String(err);
    lines.push(`Could not inspect \`${filePath}\`: ${message}`);
    lines.push("");
    lines.push(EXPLORE_HINT);
    return lines.join("\n");
  }

  if (stat.isDirectory()) {
    lines.push(`## ${filePath || "/"}`);
    lines.push(buildDirListing(localPath, filePath));
    lines.push("");
    lines.push(EXPLORE_HINT);
    return lines.join("\n");
  }

  if (isBinaryFile(fullFilePath)) {
    const ext = extname(filePath).replace(".", "");
    lines.push(`## ${filePath}`);
    lines.push(
      `Binary file (${ext}, ${formatSize(stat.size)}). Use \`read\` or \`bash\` tools at the path above to inspect.`,
    );
    return lines.join("\n");
  }

  let content: string;
  try {
    content = readFileSync(fullFilePath, "utf-8");
  } catch {
    lines.push(`Could not read \`${filePath}\` as UTF-8 text.`);
    lines.push("");
    lines.push(EXPLORE_HINT);
    return lines.join("\n");
  }

  lines.push(`## ${filePath}`);
  lines.push(truncateInlineFile(content, fullFilePath));
  lines.push("");
  lines.push(EXPLORE_HINT);
  return lines.join("\n");
}
