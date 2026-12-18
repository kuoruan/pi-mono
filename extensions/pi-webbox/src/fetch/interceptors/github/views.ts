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
  opendirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { extname, resolve, sep } from "node:path";

import { formatSize } from "@earendil-works/pi-coding-agent";

import { isRecord } from "#src/support/values.ts";

import type { GitHubUrlInfo } from "./url.ts";

export const MAX_TREE_ENTRIES = 200;
const MAX_INLINE_FILE_CHARS = 100_000;
/** README bytes kept inline, in either the API or the cloned route. */
const MAX_README_CHARS = 8192;
/** A UTF-8 code point takes at most this many bytes. */
const MAX_UTF8_BYTES_PER_CHAR = 4;

/** Bounds for the issue/PR view's conversation section. */
const MAX_ISSUE_COMMENTS = 50;
const MAX_ISSUE_COMMENT_CHARS = 1000;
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

type JsonParseResult = { ok: true; value: unknown } | { ok: false };

function tryParseJson(text: string): JsonParseResult {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function loginOf(value: unknown): string | undefined {
  const record = asRecord(value);
  return typeof record?.login === "string" ? record.login : undefined;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

type ThreadComment = GitHubThreadData["comments"][number];

function parseThreadComment(entry: unknown): ThreadComment | null {
  const comment = asRecord(entry);
  if (!comment || typeof comment.body !== "string") return null;
  return {
    author: loginOf(comment.user),
    createdAt: optionalString(comment, "created_at"),
    body: comment.body,
  };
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
  const issueResult = tryParseJson(issueJson);
  const commentsResult = tryParseJson(commentsJson);
  if (!issueResult.ok || !commentsResult.ok) return null;
  const record = asRecord(issueResult.value);
  if (!record || !Array.isArray(commentsResult.value)) return null;
  if (typeof record.title !== "string" || typeof record.state !== "string") return null;
  return {
    title: record.title,
    state: record.state,
    author: loginOf(record.user),
    createdAt: optionalString(record, "created_at"),
    body: optionalString(record, "body"),
    comments: commentsResult.value.flatMap((entry) => {
      const comment = parseThreadComment(entry);
      return comment ? [comment] : [];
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
 * Reads at most enough bytes to cover the first `maxChars` characters plus
 * one extra code point, so truncation notes still trigger without loading a
 * huge file into memory.
 *
 * @param filePath - The file to read.
 * @param maxChars - The character budget the caller will keep.
 * @returns The decoded prefix.
 */
function readFilePrefix(filePath: string, maxChars: number): string {
  const maxBytes = maxChars * MAX_UTF8_BYTES_PER_CHAR + MAX_UTF8_BYTES_PER_CHAR;
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

interface DirNames {
  names: string[];
  truncated: boolean;
}

/**
 * Inserts a name into a sorted bounded list, keeping the first `limit` names in
 * lexicographic order.
 *
 * @param names - The sorted retained names.
 * @param name - The candidate name.
 * @param limit - Maximum names to retain.
 * @returns True when another entry exists beyond the retained names.
 */
function retainSortedName(names: string[], name: string, limit: number): boolean {
  let index = names.length;
  while (index > 0) {
    const previous = names[index - 1];
    if (previous === undefined || previous <= name) break;
    index -= 1;
  }
  if (index >= limit) return true;
  names.splice(index, 0, name);
  if (names.length > limit) {
    names.pop();
    return true;
  }
  return false;
}

/**
 * Streams a directory while retaining only the lexicographically first
 * `limit` names, so a huge directory is not loaded into memory.
 *
 * @param dirPath - The directory to list.
 * @param limit - Maximum names to return.
 * @returns The sorted names and whether more entries exist, or `null` when unreadable.
 */
function readDirNames(dirPath: string, limit: number): DirNames | null {
  let dir: ReturnType<typeof opendirSync>;
  try {
    dir = opendirSync(dirPath);
  } catch /* c8 ignore next */ {
    return null;
  }
  const names: string[] = [];
  let truncated = false;
  try {
    for (;;) {
      const entry = dir.readSync();
      if (entry === null) break;
      if (entry.name === ".git") continue;
      if (retainSortedName(names, entry.name, limit)) truncated = true;
    }
  } catch /* c8 ignore next */ {
    return null;
  } finally {
    dir.closeSync();
  }
  return { names, truncated };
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
  const normalizedRoot = resolve(rootPath);
  const candidate = resolve(normalizedRoot, relativePath);
  if (candidate !== normalizedRoot) {
    const rootPrefix = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;
    if (!candidate.startsWith(rootPrefix)) return null;
  }
  if (!existsSync(candidate)) return candidate;
  try {
    const realRoot = realpathSync(normalizedRoot);
    const realCandidate = realpathSync(candidate);
    if (realCandidate === realRoot) return candidate;
    const realRootPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
    return realCandidate.startsWith(realRootPrefix) ? candidate : null;
  } catch /* c8 ignore next */ {
    return null;
  }
}

function buildTree(rootPath: string): string {
  const entries: string[] = [];

  function walk(dir: string, relPath: string): void {
    if (entries.length >= MAX_TREE_ENTRIES) return;
    const listing = readDirNames(dir, MAX_TREE_ENTRIES);
    if (!listing) return;
    for (const item of listing.names) {
      if (entries.length >= MAX_TREE_ENTRIES) return;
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
  const listing = readDirNames(targetPath, MAX_TREE_ENTRIES);
  if (!listing) return "(directory not readable)";
  for (const item of listing.names) {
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
  if (listing.truncated) {
    lines.push(`  ... (truncated at ${MAX_TREE_ENTRIES} entries)`);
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
        return truncateReadme(readFilePrefix(readmePath, MAX_README_CHARS));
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

function rootView(localPath: string): string[] {
  const lines = ["## Structure", buildTree(localPath), ""];
  const readme = readReadme(localPath);
  if (readme) {
    lines.push("## README.md", readme, "");
  }
  lines.push(EXPLORE_HINT);
  return lines;
}

function treeView(localPath: string, dirPath: string): string[] {
  const fullDirPath = resolveWithinRepo(localPath, dirPath);
  const lines =
    fullDirPath && existsSync(fullDirPath)
      ? [`## ${dirPath || "/"}`, buildDirListing(localPath, dirPath)]
      : missingPathView(dirPath, localPath);
  lines.push("", EXPLORE_HINT);
  return lines;
}

function fileView(filePath: string, fullFilePath: string, size: number): string[] {
  if (isBinaryFile(fullFilePath)) {
    const ext = extname(filePath).replace(".", "");
    return [
      `## ${filePath}`,
      `Binary file (${ext}, ${formatSize(size)}). Use \`read\` or \`bash\` tools at the path above to inspect.`,
    ];
  }

  let content: string;
  try {
    content = readFilePrefix(fullFilePath, MAX_INLINE_FILE_CHARS);
  } catch {
    return [`Could not read \`${filePath}\` as UTF-8 text.`, "", EXPLORE_HINT];
  }

  return [`## ${filePath}`, truncateInlineFile(content, fullFilePath), "", EXPLORE_HINT];
}

function blobView(localPath: string, filePath: string): string[] {
  const fullFilePath = resolveWithinRepo(localPath, filePath);
  if (!fullFilePath || !existsSync(fullFilePath)) {
    return [...missingPathView(filePath, localPath), "", EXPLORE_HINT];
  }

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(fullFilePath);
  } catch (err) /* c8 ignore next */ {
    const message = err instanceof Error ? err.message : String(err);
    return [`Could not inspect \`${filePath}\`: ${message}`, "", EXPLORE_HINT];
  }

  if (stat.isDirectory()) {
    return [`## ${filePath || "/"}`, buildDirListing(localPath, filePath), "", EXPLORE_HINT];
  }

  return fileView(filePath, fullFilePath, stat.size);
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
  const lines = [`Repository cloned to: ${localPath}`, ""];
  if (info.type === "root") {
    lines.push(...rootView(localPath));
    return lines.join("\n");
  }
  if (info.type === "tree") {
    lines.push(...treeView(localPath, info.path || ""));
    return lines.join("\n");
  }
  lines.push(...blobView(localPath, info.path || ""));
  return lines.join("\n");
}
