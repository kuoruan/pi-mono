import { describe, expect, it } from "vitest";

import { readConfig } from "#src/config/config.ts";
import { proxySettingsFor } from "#src/config/proxy.ts";

import { writeConfig } from "./support/config.ts";

describe("proxySettingsFor", () => {
  it("is direct for both paths when the key is absent", () => {
    expect(proxySettingsFor({})).toEqual({
      api: { kind: "direct" },
      fetch: { kind: "direct" },
    });
  });

  it("applies a string to both paths", () => {
    expect(proxySettingsFor({ proxy: "env" })).toEqual({
      api: { kind: "env" },
      fetch: { kind: "env" },
    });
  });

  it("decides the paths separately, and does not inherit between them", () => {
    expect(proxySettingsFor({ proxy: { fetch: "http://proxy.corp:8080" } })).toEqual({
      api: { kind: "direct" },
      fetch: { kind: "proxy", url: "http://proxy.corp:8080" },
    });
  });

  it("keeps a path invalid instead of falling back to direct", () => {
    expect(proxySettingsFor({ proxy: { api: "socks5://proxy.corp:1080" } }).api).toEqual({
      kind: "invalid",
      reason: "unsupported proxy protocol: socks5:",
    });
  });
});

describe("the proxy key as read from disk", () => {
  it("survives a save and a reload in both shapes", () => {
    writeConfig({ provider: "brave", proxy: "env" });
    expect(readConfig().proxy).toBe("env");

    writeConfig({ provider: "brave", proxy: { api: "direct", fetch: "env" } });
    expect(readConfig().proxy).toEqual({ api: "direct", fetch: "env" });
  });

  it("keeps a wrongly typed value so its path fails closed instead of going direct", () => {
    writeConfig({ provider: "brave", proxy: 42 });
    const config = readConfig();

    expect(config.proxy).toBe(42);
    expect(config.provider).toBe("brave");
    expect(proxySettingsFor(config)).toEqual({
      api: { kind: "invalid", reason: "expected a string or an object, got number" },
      fetch: { kind: "invalid", reason: "expected a string or an object, got number" },
    });
  });

  it("fails both paths on a key it does not know", () => {
    expect(proxySettingsFor({ proxy: { fetxh: "env" } })).toEqual({
      api: { kind: "invalid", reason: "unknown key: fetxh" },
      fetch: { kind: "invalid", reason: "unknown key: fetxh" },
    });
  });
});
