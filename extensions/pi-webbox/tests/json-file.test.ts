/**
 * `loadJsonFile` / `saveJsonFile` — the config file's only reader and writer.
 *
 * The volume is in memory, so a test run never touches the real agent dir.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadJsonFile, saveJsonFile } from "#src/config/json-file.ts";

import { resetVolume } from "./support/memfs.ts";

vi.mock("node:fs");

const PATH = "/agent/webbox/config.json";

beforeEach(() => {
  resetVolume();
  vi.restoreAllMocks();
});

describe("loadJsonFile", () => {
  it("returns {} when the file does not exist", () => {
    expect(loadJsonFile(PATH)).toEqual({});
  });

  it("parses a JSON object", () => {
    mkdirSync("/agent/webbox", { recursive: true });
    writeFileSync(PATH, JSON.stringify({ provider: "brave" }), "utf-8");
    expect(loadJsonFile(PATH)).toEqual({ provider: "brave" });
  });

  it("degrades a malformed file to {} and says once where it happened", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mkdirSync("/agent/webbox", { recursive: true });
    writeFileSync(PATH, "{ not json", "utf-8");

    expect(loadJsonFile(PATH)).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(PATH);
  });

  it.each(['"a string"', "42", "null", "[]"])("degrades the non-object root %s to {}", (text) => {
    mkdirSync("/agent/webbox", { recursive: true });
    writeFileSync(PATH, text, "utf-8");
    expect(loadJsonFile(PATH)).toEqual({});
  });
});

describe("saveJsonFile", () => {
  it("writes formatted JSON with a trailing newline and creates parents", () => {
    expect(saveJsonFile("/agent/webbox/nested/config.json", { provider: "brave" })).toBe(true);
    expect(readFileSync("/agent/webbox/nested/config.json", "utf-8")).toBe(
      '{\n  "provider": "brave"\n}\n',
    );
  });

  it("reports a filesystem failure instead of throwing", () => {
    mkdirSync("/agent/webbox", { recursive: true });
    writeFileSync("/agent/webbox/blocker", "not a directory", "utf-8");
    expect(saveJsonFile("/agent/webbox/blocker/config.json", { provider: "brave" })).toBe(false);
    expect(existsSync("/agent/webbox/blocker/config.json")).toBe(false);
  });

  it("renames a temporary file into place, leaving none behind", () => {
    expect(saveJsonFile(PATH, { provider: "brave" })).toBe(true);
    expect(existsSync(`${PATH}.tmp`)).toBe(false);
  });

  it("round-trips through loadJsonFile", () => {
    const config = { provider: "searxng", apiKeys: { brave: "k" }, otherField: "keep" };
    expect(saveJsonFile(PATH, config)).toBe(true);
    expect(loadJsonFile(PATH)).toEqual(config);
  });
});
