import { readFileSync } from "node:fs";

import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";

import { WebToolsConfigSchema } from "#src/config/schema.ts";

const FILE = new URL("../schemas/config.schema.json", import.meta.url);
const SCHEMA = JSON.parse(readFileSync(FILE, "utf-8")) as {
  $id: string;
  properties: Record<string, unknown>;
};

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
