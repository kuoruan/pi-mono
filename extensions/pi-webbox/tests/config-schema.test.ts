import { readFileSync } from "node:fs";

import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import { WebToolsConfigSchema } from "#src/config/schema.ts";

const FILE = new URL("../schemas/config.schema.json", import.meta.url);
const SCHEMA = JSON.parse(readFileSync(FILE, "utf-8")) as {
  $id: string;
  properties: Record<string, unknown>;
};

function checkPublishedSchema(value: unknown): boolean {
  return Value.Check(SCHEMA as Parameters<typeof Value.Check>[0], value);
}

describe("config schema file", () => {
  it("describes exactly the keys the loader accepts", () => {
    // `$schema` is editor association, not a config key, so it has no counterpart.
    const documented = Object.keys(SCHEMA.properties)
      .filter((key) => key !== "$schema")
      .toSorted();
    expect(documented).toEqual(Object.keys(WebToolsConfigSchema.properties).toSorted());
  });

  it("names itself at the path it ships under", () => {
    expect(SCHEMA.$id).toBe(
      "https://raw.githubusercontent.com/kuoruan/pi-mono/master/extensions/pi-webbox/schemas/config.schema.json",
    );
  });

  it("accepts fetch limits and nested cache settings", () => {
    expect(
      Value.Check(WebToolsConfigSchema, {
        fetch: { maxDownloadSize: 1024, cache: { enabled: true, maxSize: "128 MiB" } },
      }),
    ).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { maxDownloadSize: "10MB" } })).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { maxDownloadSize: "1.5 MiB" } })).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { maxDownloadSize: 0 } })).toBe(false);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { maxDownloadSize: 1.5 } })).toBe(false);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { maxDownloadSize: "10 MBs" } })).toBe(false);
    expect(
      Value.Check(WebToolsConfigSchema, { fetch: { cache: { maxSize: 2048, maxEntries: 4 } } }),
    ).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { maxSize: "2 KiB" } } })).toBe(
      true,
    );
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { maxSize: 1.5 } } })).toBe(false);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { maxEntries: 1.5 } } })).toBe(
      false,
    );
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: 60 } } })).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: "30m" } } })).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: "1.5h" } } })).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: "500ms" } } })).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: "1H" } } })).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: "60" } } })).toBe(false);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: "1w" } } })).toBe(false);
    expect(Value.Check(WebToolsConfigSchema, { fetch: { cache: { ttl: 0 } } })).toBe(false);
  });

  it("accepts GitHub options with explicit size and duration units only", () => {
    expect(
      Value.Check(WebToolsConfigSchema, {
        interceptors: { github: { maxRepoSize: "350MB", cloneTimeout: "30s" } },
      }),
    ).toBe(true);
    for (const bad of [
      { maxRepoSize: 350 },
      { maxRepoSize: "350" },
      { maxRepoSize: "350MBs" },
      { cloneTimeout: 30 },
      { cloneTimeout: "30" },
    ]) {
      expect(Value.Check(WebToolsConfigSchema, { interceptors: { github: bad } })).toBe(false);
    }
  });

  it("accepts provider options keyed by provider and option name", () => {
    expect(
      Value.Check(WebToolsConfigSchema, {
        options: { grok: { model: "grok-test" }, custom: { mode: "fast" } },
      }),
    ).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { options: "grok" })).toBe(false);
    expect(Value.Check(WebToolsConfigSchema, { options: { grok: { model: 1 } } })).toBe(false);
  });

  it("validates proxy shapes in the published editor schema", () => {
    expect(checkPublishedSchema({ proxy: "direct" })).toBe(true);
    expect(checkPublishedSchema({ proxy: "env" })).toBe(true);
    expect(checkPublishedSchema({ proxy: "http://proxy.corp:8080" })).toBe(true);
    expect(checkPublishedSchema({ proxy: "HTTP://proxy.corp:8080" })).toBe(true);
    expect(checkPublishedSchema({ proxy: " http://proxy.corp:8080 " })).toBe(true);
    expect(checkPublishedSchema({ proxy: { api: "direct", fetch: "https://proxy.test" } })).toBe(
      true,
    );
    expect(checkPublishedSchema({ proxy: 123 })).toBe(false);
    expect(checkPublishedSchema({ proxy: "not-a-proxy" })).toBe(false);
    expect(checkPublishedSchema({ proxy: "http://?" })).toBe(false);
    expect(checkPublishedSchema({ proxy: "http://#" })).toBe(false);
    expect(checkPublishedSchema({ proxy: "http:///" })).toBe(false);
    expect(checkPublishedSchema({ proxy: { api: "direct", extra: "env" } })).toBe(false);
  });

  it("accepts provider lists for search and fetch but not for answer", () => {
    expect(
      Value.Check(WebToolsConfigSchema, {
        provider: { search: ["brave", "exa"], fetch: ["http", "jina"] },
      }),
    ).toBe(true);
    expect(Value.Check(WebToolsConfigSchema, { provider: { answer: ["grok"] } })).toBe(false);
    expect(Value.Check(WebToolsConfigSchema, { provider: { search: [] } })).toBe(false);
  });
});
