/**
 * Per-package test setup: redirect HOME and clear the persisted config before
 * every test.
 *
 * `HOME` moves to a fresh temp dir so nothing under the developer's real
 * `<agent-dir>/webbox/` is read or written. Only `node:` builtins are imported
 * statically — ESM hoists imports above the top-level statements, so a static
 * import of the extension's own modules would resolve `homedir()` before the
 * redirect below takes effect.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeEach } from "vitest";

const TEST_HOME = mkdtempSync(join(tmpdir(), "pi-webbox-test-home-"));
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
delete process.env.PI_CODING_AGENT_DIR;
delete process.env.XDG_CONFIG_HOME;

beforeEach(async () => {
  delete process.env.PI_CODING_AGENT_DIR;
  delete process.env.XDG_CONFIG_HOME;

  const { getConfigPath } = await import("#src/config/config.ts");
  rmSync(getConfigPath(), { force: true });

  const { clearProviderEnv } = await import("./support/env.ts");
  clearProviderEnv();

  const { resetTransport } = await import("./support/transport.ts");
  resetTransport();
});

afterAll(() => {
  rmSync(TEST_HOME, { recursive: true, force: true });
});
