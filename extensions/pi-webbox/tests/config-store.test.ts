import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { loadProviderModules } from "#src/catalog/module-loader.ts";
import { BUILTIN_PROVIDERS } from "#src/catalog/registry.ts";
import { createConfigStore, getExtensionDir, readConfig, writeConfig } from "#src/config/config.ts";
import { resolveMaxDownloadSize } from "#src/config/fetch-limits.ts";
import { registerWebTools } from "#src/extension.ts";
import { prepareProvider } from "#src/runtime/prepare.ts";
import { createTestConfigStore } from "#tests/support/config-store.ts";
import { createMockPi, createMockCtx, runWebboxCommand } from "#tests/support/pi.ts";
import { createTestPageFetcher } from "#tests/support/transport.ts";

let cleanupDirs: string[] = [];

afterEach(() => {
  for (const dir of cleanupDirs) rmSync(dir, { recursive: true, force: true });
  cleanupDirs = [];
});

describe("createConfigStore — injected paths and environment", () => {
  it("resolves every directory under the supplied root and keeps the default path unchanged", () => {
    const isolated = createTestConfigStore({ BRAVE_SEARCH_API_KEY: "from-env" });
    cleanupDirs.push(isolated.rootDir);

    expect(isolated.store.paths.rootDir).toBe(isolated.rootDir);
    expect(isolated.store.paths.configFile).toBe(join(isolated.rootDir, "config.json"));
    expect(isolated.store.paths.providersDir).toBe(join(isolated.rootDir, "providers"));
    expect(isolated.store.paths.cacheDir).toBe(join(isolated.rootDir, "cache", "content"));
    expect(isolated.store.env).toEqual({ BRAVE_SEARCH_API_KEY: "from-env" });

    const production = createConfigStore();
    expect(production.paths.rootDir).toBe(getExtensionDir());
    expect(production.paths.configFile).not.toBe(isolated.store.paths.configFile);
    expect(production.env).toBe(process.env);
  });

  it("round-trips through an explicit store without reading the default config file", () => {
    const isolated = createTestConfigStore();
    cleanupDirs.push(isolated.rootDir);

    expect(writeConfig({ provider: "brave", apiKeys: { brave: "stored" } }, isolated.store)).toBe(
      true,
    );
    expect(existsSync(isolated.store.paths.configFile)).toBe(true);
    expect(readConfig(isolated.store)).toEqual({
      provider: "brave",
      apiKeys: { brave: "stored" },
    });
  });

  it("drives provider readiness and credentials from the supplied env", async () => {
    const isolated = createTestConfigStore({ BRAVE_SEARCH_API_KEY: "env-key" });
    cleanupDirs.push(isolated.rootDir);
    const catalog = await loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      dir: isolated.store.paths.providersDir,
    });

    expect(() => prepareProvider(catalog, {}, { tool: "search", bound: "brave", env: {} })).toThrow(
      /needs an API key \(set BRAVE_SEARCH_API_KEY\)/,
    );
    const prepared = prepareProvider(
      catalog,
      {},
      {
        tool: "search",
        bound: "brave",
        env: isolated.store.env,
      },
    );
    expect(prepared.providerName).toBe("brave");
    expect(prepared.creds.apiKey).toBe("env-key");
  });

  it("registers tools from the store passed to registerWebTools", async () => {
    const isolated = createTestConfigStore();
    cleanupDirs.push(isolated.rootDir);
    expect(writeConfig({ provider: { search: null, fetch: "http" } }, isolated.store)).toBe(true);
    const { pi, captured } = createMockPi();
    await registerWebTools(pi, {
      configStore: isolated.store,
      pageFetcher: createTestPageFetcher({
        maxDownloadSize: resolveMaxDownloadSize(readConfig(isolated.store)),
      }),
    });

    expect([...captured.tools.keys()]).toEqual(["web_fetch"]);
  });

  it("reports the injected store's cache path in /webbox status", async () => {
    const isolated = createTestConfigStore();
    cleanupDirs.push(isolated.rootDir);
    writeConfig(
      { provider: { search: null, fetch: "http" }, fetch: { cache: { enabled: true } } },
      isolated.store,
    );
    const { pi, captured } = createMockPi();
    await registerWebTools(pi, {
      configStore: isolated.store,
      pageFetcher: createTestPageFetcher({
        maxDownloadSize: resolveMaxDownloadSize(readConfig(isolated.store)),
      }),
    });
    const ctx = createMockCtx();

    await runWebboxCommand(captured, "status", ctx);

    const report = ctx.ui.notify.mock.calls.map(([message]) => message).join("\n");
    expect(report).toContain(`dir: ${isolated.store.paths.cacheDir}`);
    expect(report).not.toContain(`dir: ${getExtensionDir()}`);
  });
});
