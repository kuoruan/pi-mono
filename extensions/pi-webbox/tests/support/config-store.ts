/**
 * A config store rooted in a fresh temporary directory, so tests can pass an
 * explicit store into registration and session creation without touching the
 * default agent directory.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createConfigStore, type ConfigEnvironment, type ConfigStore } from "#src/config/config.ts";

export interface TestConfigStore {
  store: ConfigStore;
  rootDir: string;
  cleanup(): void;
}

/**
 * Creates an isolated store whose config, providers and cache live under its own temp root.
 *
 * @param env - Environment view exposed by the store.
 * @returns The store, its root directory and a cleanup callback.
 */
export function createTestConfigStore(env: ConfigEnvironment = {}): TestConfigStore {
  const rootDir = mkdtempSync(join(tmpdir(), "webbox-config-store-"));
  return {
    rootDir,
    store: createConfigStore({ rootDir, env }),
    cleanup: () => rmSync(rootDir, { recursive: true, force: true }),
  };
}
