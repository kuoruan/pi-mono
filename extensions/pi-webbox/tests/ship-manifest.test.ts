import { describe, expect, it } from "vitest";

import { verifyShipManifest } from "./support/manifest.ts";

describe("publish manifest", () => {
  it("`package.json` `files` array covers every production .ts module across the tree", () => {
    // `../package.json` so the helper resolves the package root, not `tests/`.
    const manifest = verifyShipManifest(new URL("../package.json", import.meta.url).href);
    expect(manifest.missing).toEqual([]);
    expect(manifest.stale).toEqual([]);
  });
});
