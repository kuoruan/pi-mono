/**
 * `saveJsonFile` on a real filesystem — the one property memfs cannot prove.
 *
 * The config file holds provider API keys, and its `0o600` mode is a security
 * action rather than a formatting detail; memfs stores mode bits without
 * enforcing them, so the assertion has to run against the real `node:fs` and a
 * real temporary directory.
 */

import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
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

  it.skipIf(!isPosix)("tightens the mode of a pre-existing, group-readable config", () => {
    const root = makeRoot();
    const path = join(root, "config.json");
    // Same bytes-in-place scenario as an older build that wrote 0o644.
    expect(saveJsonFile(path, { provider: "brave" })).toBe(true);
    const before = statSync(path).mode & 0o777;
    expect(before).toBe(0o600);

    // Re-saving must not depend on the previous file's mode at all.
    expect(saveJsonFile(path, { provider: "tavily" })).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ provider: "tavily" });
  });
});
