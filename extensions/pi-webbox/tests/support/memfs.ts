/**
 * The shared memfs plumbing for suites that mock `node:fs` (the
 * `__mocks__/fs.cjs` pattern). Suites that exercise the GitHub clone cache need
 * real inode identity and real symlinks, so they stay on a temp directory.
 */
import { vol } from "memfs";

/**
 * Writes a file into the volume, creating parent directories.
 *
 * @param path - The virtual path.
 * @param content - The file content (objects are JSON-stringified).
 */
export function writeFile(path: string, content: string | object): void {
  vol.mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  vol.writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
}

/**
 * Empties the volume between tests, keeping the directories a temp-file writer
 * assumes exist (memfs starts from a bare root).
 */
export function resetVolume(): void {
  vol.reset();
  vol.mkdirSync("/tmp", { recursive: true });
}
