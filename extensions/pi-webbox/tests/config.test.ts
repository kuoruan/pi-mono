import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { getConfigPath, readConfig, writeConfig } from "#src/config/config.ts";

import { resetVolume } from "./support/memfs.ts";

// The whole filesystem is in memory: a test run never writes into the real
// agent directory.
vi.mock("node:fs");

const CONFIG_PATH = getConfigPath();

/** A config file carrying a key the schema does not know: it must survive a read. */
interface ConfigWithUnknownKey {
  otherField?: string;
}

beforeEach(() => {
  resetVolume();
});

function writeRaw(contents: string): void {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  writeFileSync(CONFIG_PATH, contents, "utf-8");
}

describe("getConfigPath", () => {
  it("resolves to <agent-dir>/webbox/config.json, not Pi's extensions dir", () => {
    expect(getConfigPath()).toBe(CONFIG_PATH);
    expect(CONFIG_PATH).toMatch(/[\\/]\.pi[\\/]agent[\\/]webbox[\\/]config\.json$/);
    expect(CONFIG_PATH).not.toContain("extensions");
  });
});

describe("readConfig — fail-soft posture", () => {
  it("returns {} when the file does not exist", () => {
    expect(readConfig()).toEqual({});
  });

  it("returns {} on malformed JSON (matches the loader's tolerance)", () => {
    writeRaw("{ not valid json");
    expect(readConfig()).toEqual({});
  });

  it("returns {} when the file is a directory (EISDIR)", () => {
    mkdirSync(CONFIG_PATH, { recursive: true });
    try {
      expect(readConfig()).toEqual({});
    } finally {
      rmSync(CONFIG_PATH, { recursive: true, force: true });
    }
  });

  it("drops a wrong-typed field and returns {} when nothing else is present", () => {
    writeRaw(JSON.stringify({ provider: 123 }));
    expect(readConfig()).toEqual({});
  });
});

describe("readConfig — per-field schema salvage", () => {
  it("keeps the rest of the config when one top-level field is wrong-typed", () => {
    writeRaw(JSON.stringify({ provider: 123, apiKeys: { brave: "k" }, otherField: "keep" }));
    expect(readConfig()).toEqual({ apiKeys: { brave: "k" }, otherField: "keep" });
  });

  it("drops only the offending guidance leaf (wrong-typed description), keeping its siblings", () => {
    // The GuidanceFields.description enrollment regression: a wrong-typed
    // nested leaf must cost that field alone, never the whole config.
    writeRaw(
      JSON.stringify({
        provider: "brave",
        apiKeys: { brave: "k" },
        guidance: {
          search: { promptSnippet: "snip", description: 123 },
          fetch: { promptSnippet: "snip2" },
        },
      }),
    );
    expect(readConfig()).toEqual({
      provider: "brave",
      apiKeys: { brave: "k" },
      guidance: {
        search: { promptSnippet: "snip" },
        fetch: { promptSnippet: "snip2" },
      },
    });
  });

  it("drops a whole array field on one bad element rather than leaving a sparse hole", () => {
    writeRaw(
      JSON.stringify({
        provider: "brave",
        guidance: { search: { promptSnippet: "snip", promptGuidelines: ["a", 5] } },
      }),
    );
    expect(readConfig()).toEqual({
      provider: "brave",
      guidance: { search: { promptSnippet: "snip" } },
    });
  });

  it("deletes the key a JSON-pointer segment names, not its escaping", () => {
    // Typebox joins path keys with `/` and does not escape a `/` inside one, so
    // `a/b` arrives as two segments. Undecoded, the walk stops at a key that is
    // not there and salvage would throw the whole config away.
    writeRaw(JSON.stringify({ apiKeys: { "a/b": 1, "c~d": 2 }, otherField: "keep" }));
    // Both entries go; the now-empty map stays, the way an emptied
    // `interceptors` object does.
    expect(readConfig()).toEqual({ apiKeys: {}, otherField: "keep" });
  });

  it("drops a wrong-typed interceptors union field, keeping the rest", () => {
    writeRaw(JSON.stringify({ provider: "brave", interceptors: "nope" }));
    expect(readConfig()).toEqual({ provider: "brave" });
  });

  it("drops the whole provider key when one slot is wrong-typed", () => {
    // A union with an invalid member makes `/provider` itself an error path, so
    // salvage removes the key rather than one field: a typo means "no scoping",
    // which registers the default tools, never a silently disabled tool.
    writeRaw(JSON.stringify({ provider: { search: 123, fetch: "exa" }, apiKeys: { exa: "k" } }));
    expect(readConfig()).toEqual({ apiKeys: { exa: "k" } });
  });

  it("keeps a well-formed object provider", () => {
    writeRaw(JSON.stringify({ provider: { search: "brave", fetch: "tavily" } }));
    expect(readConfig()).toEqual({ provider: { search: "brave", fetch: "tavily" } });
    writeRaw(JSON.stringify({ provider: {} }));
    expect(readConfig()).toEqual({ provider: {} });
  });

  it("keeps an explicit null slot — the only way to disable a tool", () => {
    // A name the catalog cannot serve is a slot error; a wrong *type* is a
    // salvage path. `null` is neither, so it must survive the schema read.
    writeRaw(JSON.stringify({ provider: { search: null, fetch: "http" } }));
    expect(readConfig()).toEqual({ provider: { search: null, fetch: "http" } });
  });

  it("drops a single wrong-typed apiKeys record entry, keeping the valid keys", () => {
    writeRaw(JSON.stringify({ provider: "brave", apiKeys: { brave: "k", broken: 7 } }));
    expect(readConfig()).toEqual({ provider: "brave", apiKeys: { brave: "k" } });
  });

  it("does not let prototype-chain key names break salvage of a slash-named key", () => {
    writeRaw(JSON.stringify({ provider: "brave", apiKeys: { "constructor/x": 1 } }));
    expect(readConfig()).toEqual({ provider: "brave", apiKeys: {} });
  });
});

describe("readConfig — released-shape compatibility", () => {
  it("loads a minimal { provider, apiKeys } config unchanged", () => {
    writeRaw(JSON.stringify({ provider: "brave", apiKeys: { brave: "k" } }));
    expect(readConfig()).toEqual({ provider: "brave", apiKeys: { brave: "k" } });
  });

  it("loads the legacy top-level apiKey field", () => {
    writeRaw(JSON.stringify({ apiKey: "legacy" }));
    expect(readConfig()).toMatchObject({ apiKey: "legacy" });
  });

  it("preserves unknown top-level keys (otherField round-trip contract)", () => {
    // The released /webbox migrate-legacy-apiKey test relies on this:
    // unknown keys MUST NOT be stripped by the schema reader.
    writeRaw(JSON.stringify({ apiKey: "k", otherField: "keep" }));
    const cfg = readConfig() as ConfigWithUnknownKey;
    expect(cfg.otherField).toBe("keep");
  });

  it("loads the guidance subtree with web_search + web_fetch", () => {
    writeRaw(
      JSON.stringify({
        guidance: {
          search: { promptSnippet: "snip", promptGuidelines: ["a", "b"] },
          fetch: { promptSnippet: "snip2" },
        },
      }),
    );
    const cfg = readConfig();
    expect(cfg.guidance?.search?.promptSnippet).toBe("snip");
    expect(cfg.guidance?.fetch?.promptSnippet).toBe("snip2");
  });
});

describe("readConfig — interceptors.github union", () => {
  it("accepts the boolean true shorthand", () => {
    writeRaw(JSON.stringify({ interceptors: { github: true } }));
    expect(readConfig().interceptors?.github).toBe(true);
  });

  it("accepts the boolean false shorthand", () => {
    writeRaw(JSON.stringify({ interceptors: { github: false } }));
    expect(readConfig().interceptors?.github).toBe(false);
  });

  it("accepts the object override form", () => {
    writeRaw(
      JSON.stringify({
        interceptors: { github: { maxRepoSize: "1000MB", clonePath: "/x" } },
      }),
    );
    const gh = readConfig().interceptors?.github;
    expect(gh).toEqual({ maxRepoSize: "1000MB", clonePath: "/x" });
  });

  it("drops only the type-incompatible github entry (per-field salvage)", () => {
    // A number is neither boolean nor a GitHubInterceptorOptions object —
    // the offending field alone falls back, not the whole config.
    writeRaw(JSON.stringify({ provider: "brave", interceptors: { github: 42 } }));
    expect(readConfig()).toEqual({ provider: "brave", interceptors: {} });
  });
});

describe("writeConfig", () => {
  it("round-trips a config through readConfig", () => {
    expect(writeConfig({ provider: "brave", apiKeys: { brave: "k" } })).toBe(true);
    expect(readConfig()).toEqual({ provider: "brave", apiKeys: { brave: "k" } });
  });

  it("preserves the interceptors.github stanza across save+load", () => {
    expect(writeConfig({ interceptors: { github: { maxRepoSize: "500MB" } } })).toBe(true);
    expect(readConfig().interceptors?.github).toEqual({ maxRepoSize: "500MB" });
  });
});
