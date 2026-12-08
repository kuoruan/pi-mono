/**
 * `saveJsonFile` on a real filesystem — the one property memfs cannot prove.
 *
 * The config file holds provider API keys, and its `0o600` mode is a security
 * action rather than a formatting detail; memfs stores mode bits without
 * enforcing them, so the assertion has to run against the real `node:fs` and a
 * real temporary directory.
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { saveJsonFile } from "#src/config/json-file.ts";

const isPosix = process.platform !== "win32";
let roots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-webbox-jsonfile-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe("saveJsonFile — real filesystem", () => {
  it.skipIf(!isPosix)("creates the config file readable only by its owner", () => {
    const path = join(makeRoot(), "webbox", "config.json");

    expect(saveJsonFile(path, { apiKeys: { brave: "secret" } })).toBe(true);

    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it.skipIf(!isPosix)("replaces a pre-existing, group-readable config privately", () => {
    const root = makeRoot();
    const path = join(root, "config.json");
    // What an older build left behind: group-readable bytes.
    writeFileSync(path, JSON.stringify({ provider: "searxng" }), { mode: 0o644 });
    chmodSync(path, 0o644);
    expect(statSync(path).mode & 0o777).toBe(0o644);

    expect(saveJsonFile(path, { provider: "tavily" })).toBe(true);

    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ provider: "tavily" });
  });

  it("leaves the target untouched and clears its temp file when the commit fails", () => {
    const root = makeRoot();
    const path = join(root, "config.json");
    // A directory where the file belongs: the temp file writes, the rename cannot.
    mkdirSync(path);

    expect(saveJsonFile(path, { provider: "brave" })).toBe(false);

    expect(statSync(path).isDirectory()).toBe(true);
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });
});
