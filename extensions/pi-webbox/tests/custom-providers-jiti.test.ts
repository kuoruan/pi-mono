/**
 * The one property the injected-importer suite cannot prove: a real `.ts` file
 * is compiled and evaluated by `jiti`, the importer production uses. Real
 * directories here, because jiti reads the disk itself.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { createSearchCallContext } from "#src/catalog/context.ts";
import { loadProviderModules, providerModulesDir } from "#src/catalog/module-loader.ts";
import { BUILTIN_PROVIDERS } from "#src/catalog/registry.ts";
import { getConfigPath } from "#src/config/config.ts";
import { registerWebTools } from "#src/extension.ts";
import type { SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import {
  runWebboxCommand,
  answerSelects,
  createMockCtx,
  createMockPi,
  type CapturedPi,
} from "./support/pi.ts";

const ROOT = mkdtempSync(join(tmpdir(), "pi-webbox-providers-"));
const CONFIG_PATH = getConfigPath();

/**
 * Answers the next key prompts with an empty string (keep whatever is set).
 *
 * @param ctx - The mocked command context.
 * @param n - How many prompts to answer.
 */
function skipKeyPrompts(ctx: ReturnType<typeof createMockCtx>, n: number): void {
  const input = ctx.ui.input;
  for (let i = 0; i < n; i++) input.mockResolvedValueOnce("");
}

/**
 * Scripts a `/webbox` run: one answer per slot prompt, then the key prompts.
 *
 * @param captured - The tools and commands the session registered.
 * @param search - The label to pick for the search slot.
 * @param fetch - The label to pick for the fetch slot.
 * @param keyPrompts - How many key prompts the pick is expected to ask.
 * @returns Every notification the command produced.
 */
async function saveSlots(
  captured: CapturedPi,
  search: string,
  fetch: string,
  keyPrompts: number,
): Promise<string[]> {
  const ctx = createMockCtx({ hasUI: true });
  answerSelects(ctx, search, fetch, "None (disables web_answer)");
  skipKeyPrompts(ctx, keyPrompts);
  const notify = ctx.ui.notify;
  await runWebboxCommand(captured, "config", ctx);
  return notify.mock.calls.map((call) => call[0] as string);
}

function caseDir(name: string): string {
  const dir = join(ROOT, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Renders `/webbox status` for one session.
 *
 * @param captured - The tools and commands the session registered.
 * @returns The report text.
 */
async function showReport(captured: CapturedPi) {
  const ctx = createMockCtx({ hasUI: true });
  await runWebboxCommand(captured, "status", ctx);
  return ctx.ui.notify.mock.calls[0]?.[0] as string;
}

/**
 * Runs `web_fetch` through a session's `local` module.
 *
 * @param captured - The tools and commands the session registered.
 * @returns The tool's text content, or an empty string.
 */
async function runLocalFetch(captured: CapturedPi) {
  const result = await captured.tools
    .get("web_fetch")
    ?.execute?.("tc", { url: "https://example.com/page" }, undefined, undefined, createMockCtx());
  const block = result?.content[0];
  return block?.type === "text" ? block.text : "";
}

/**
 * Runs `web_search` against a session's `local` module.
 *
 * @param captured - The tools and commands the session registered.
 * @param provider - The provider to name in the call; omit to use the binding.
 * @returns The tool's text content, or an empty string.
 */
async function runLocalSearch(captured: CapturedPi, provider?: string) {
  const result = await captured.tools
    .get("web_search")
    ?.execute?.(
      "tc",
      { query: "q", ...(provider === undefined ? {} : { provider }) },
      undefined,
      undefined,
      createMockCtx(),
    );
  const block = result?.content[0];
  return block?.type === "text" ? block.text : "";
}

afterEach(() => {
  rmSync(providerModulesDir(), { recursive: true, force: true });
});

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
});

/**
 * Writes provider modules whose fetch output names them.
 *
 * @returns The directory they were written to.
 */
function writePair(): string {
  const dir = providerModulesDir();
  mkdirSync(dir, { recursive: true });
  for (const [file, label, body] of [
    ["one.ts", "One", "one body"],
    ["two.ts", "Two", "two body"],
  ] as const) {
    writeFileSync(
      join(dir, file),
      [
        "export default {",
        `  name: "${label.toLowerCase()}",`,
        `  label: "${label}",`,
        "  search: {",
        `    async run(query) { return { query, results: [{ title: "${label} hit", url: "https://x.test", snippet: "" }] }; },`,
        "  },",
        "  fetch: {",
        "    maxBatch: 1,",
        "    async runMany(urls) {",
        `      return urls.map((url) => ({ ok: true, url, response: { text: "${body}" } }));`,
        "    },",
        "  },",
        "};",
        "",
      ].join("\n"),
    );
  }
  return dir;
}

describe("loadProviderModules — jiti", () => {
  it("compiles a TypeScript module and passes each call its credentials", async () => {
    const dir = caseDir("typescript");
    writeFileSync(
      join(dir, "echo.ts"),
      [
        'const HEADER: string = "echo";',
        "interface Context { maxResults: number; creds: { apiKey?: string } }",
        "export default {",
        '  name: "echo",',
        '  label: "Echo",',
        '  connection: { apiKey: { required: true, env: ["ECHO_API_KEY"] } },',
        "  search: {",
        "    async run(query: string, context: Context) {",
        '      const suffix = context.creds.apiKey ?? "-";',
        "      return { query: HEADER + ':' + query + ':' + context.maxResults + ':' + suffix, results: [] };",
        "    },",
        "  },",
        "};",
        "",
      ].join("\n"),
    );

    const { metas, diagnostics } = await loadProviderModules({ dir, builtin: BUILTIN_PROVIDERS });
    expect(diagnostics).toEqual([]);

    const meta = metas.find((candidate) => candidate.name === "echo");
    expect(meta?.label).toBe("Echo");
    expect(meta?.connection?.apiKey?.env).toEqual(["ECHO_API_KEY"]);
    const response = await meta?.search?.run(
      "pi",
      createSearchCallContext({
        creds: { apiKey: "k" },
        runtime: {},
        maxResults: 2,
      }),
    );
    expect(response).toEqual({ query: "echo:pi:2:k", results: [] });
  });

  it("loads a module that imports a sibling TypeScript file", async () => {
    const dir = caseDir("relative-import");
    writeFileSync(join(dir, "_helper.ts"), 'export const LABEL: string = "Relative";\n');
    writeFileSync(
      join(dir, "local.ts"),
      [
        'import { LABEL } from "./_helper.ts";',
        "export default {",
        '  name: "relative",',
        "  label: LABEL,",
        '  search: { async run() { return { query: "q", results: [] }; } },',
        "};",
        "",
      ].join("\n"),
    );

    const { metas, diagnostics } = await loadProviderModules({ dir, builtin: [] });
    expect(diagnostics).toEqual([]);
    expect(metas.map((meta) => meta.label)).toEqual(["Relative"]);
  });

  it("supports a module with top-level await", async () => {
    const dir = caseDir("top-level-await");
    writeFileSync(
      join(dir, "tla.ts"),
      [
        'const label = await Promise.resolve("Await");',
        "export default {",
        '  name: "tla",',
        "  label,",
        '  search: { async run() { return { query: "q", results: [] }; } },',
        "};",
        "",
      ].join("\n"),
    );

    const { metas, diagnostics } = await loadProviderModules({ dir, builtin: [] });
    expect(diagnostics).toEqual([]);
    expect(metas.map((meta) => meta.label)).toEqual(["Await"]);
  });

  it("is selectable end to end through web_search", async () => {
    const dir = providerModulesDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "local.ts"),
      [
        "export default {",
        '  name: "local",',
        '  label: "Local",',
        "  search: {",
        "    async run(query) {",
        '      return { query, results: [{ title: "custom hit", url: "https://x.test", snippet: "" }] };',
        "    },",
        "  },",
        "};",
        "",
      ].join("\n"),
    );

    const { pi, captured } = createMockPi();
    await registerWebTools(pi);
    const result = await captured.tools
      .get("web_search")
      ?.execute?.(
        "tc",
        { query: "custom", provider: "local" },
        undefined,
        undefined,
        createMockCtx(),
      );

    const first = result?.content[0];
    expect(first?.type === "text" ? first.text : "").toContain("custom hit");
    expect((result?.details as SearchDetails | undefined)?.backend).toBe("local");
  });

  it("runs a class-instance module's private-field methods end to end", async () => {
    // A class instance keeps its prototype through validation and loading, so
    // both registration (which builds every adapter) and the call succeed.
    const dir = providerModulesDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "private.ts"),
      [
        "class Private {",
        '  name = "private";',
        '  label = "Private";',
        '  #prefix = "secret";',
        "  search = {",
        "    run: async (query: string) => {",
        '      return { query: `${this.#prefix}:${query}`, results: [{ title: "private hit", url: "https://x.test", snippet: "" }] };',
        "    },",
        "  };",
        "}",
        "export default new Private();",
        "",
      ].join("\n"),
    );

    const { pi, captured } = createMockPi();
    await registerWebTools(pi);
    const result = await captured.tools
      .get("web_search")
      ?.execute?.("tc", { query: "q", provider: "private" }, undefined, undefined, createMockCtx());

    const first = result?.content[0];
    expect(first?.type === "text" ? first.text : "").toContain("private hit");
    expect((result?.details as SearchDetails | undefined)?.backend).toBe("private");
  });

  it("picks the row the label names when two providers share a display name", async () => {
    const dir = providerModulesDir();
    mkdirSync(dir, { recursive: true });
    // Modules sharing one display name make the rows indistinguishable by
    // label alone, so the picker has to disambiguate them.
    writeFileSync(
      join(dir, "alpha.ts"),
      'export default { name: "alpha", label: "Twin", search: { async run() { return { results: [] }; } } };\n',
    );
    writeFileSync(
      join(dir, "beta.ts"),
      'export default { name: "beta", label: "Twin", search: { async run() { return { results: [] }; } } };\n',
    );

    const { pi, captured } = createMockPi();
    await registerWebTools(pi);
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Twin", "None (disables web_fetch)", "None (disables web_answer)");
    await runWebboxCommand(captured, "config", ctx);

    // Both rows share one display name, so the picker disambiguates by provider
    // name; "Twin" matches both, and the first one wins.
    const labels = ctx.ui.select.mock.calls[0]?.[1] as string[];
    expect(labels.filter((label) => label.startsWith("Twin"))).toEqual([
      expect.stringContaining("[alpha]"),
      expect.stringContaining("[beta]"),
    ]);
    expect(JSON.parse(readFileSync(CONFIG_PATH, "utf-8"))).toMatchObject({
      provider: { search: "alpha" },
    });
  });

  it("keeps a fetch-only module out of the search picker and in the fetch picker", async () => {
    const dir = providerModulesDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "fetchy.ts"),
      'export default { name: "fetchy", label: "Fetchy", fetch: { maxBatch: 1, async runMany() { return []; } } };\n',
    );

    const { pi, captured } = createMockPi();
    await registerWebTools(pi);
    const ctx = createMockCtx({ hasUI: true });
    const select = ctx.ui.select;
    answerSelects(ctx, "Brave", undefined, "None (disables web_answer)");
    await runWebboxCommand(captured, "config", ctx);

    const searchLabels = select.mock.calls[0][1] as string[];
    const fetchLabels = select.mock.calls[1][1] as string[];
    expect(searchLabels.some((label) => label.startsWith("Fetchy"))).toBe(false);
    expect(fetchLabels.some((label) => label.startsWith("Fetchy"))).toBe(true);
  });

  it("rejects a scanned TypeScript module without a default export", async () => {
    const dir = caseDir("named-only");
    writeFileSync(
      join(dir, "named.ts"),
      'export const name = "named";\nexport const label = "Named";\nexport const search = { async run() { return { results: [] }; } };\n',
    );

    const { metas, diagnostics } = await loadProviderModules({ dir, builtin: [] });
    expect(metas).toEqual([]);
    expect(diagnostics).toEqual([{ file: "named.ts", reason: "import failed" }]);
  });

  it("rejects a named-only .js module inside an ES module package", async () => {
    // A `"type": "module"` directory changes how Node treats the file; the
    // namespace it produces still has no default export.
    const dir = caseDir("esm-package");
    writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
    writeFileSync(
      join(dir, "named.js"),
      'export const name = "named";\nexport const label = "Named";\nexport const search = { async run() { return { results: [] }; } };\n',
    );

    const { metas, diagnostics } = await loadProviderModules({ dir, builtin: [] });
    expect(metas).toEqual([]);
    expect(diagnostics).toEqual([{ file: "named.js", reason: "import failed" }]);
  });

  it("loads a scanned .js module that assigns module.exports", async () => {
    const dir = caseDir("commonjs");
    writeFileSync(
      join(dir, "cjs.js"),
      'module.exports = { name: "cjs", label: "CJS", search: { async run() { return { results: [] }; } } };\n',
    );

    const { metas, diagnostics } = await loadProviderModules({ dir, builtin: [] });
    expect(diagnostics).toEqual([]);
    expect(metas.map((meta) => meta.name)).toEqual(["cjs"]);
  });

  it("keeps two sessions in one process independent", async () => {
    // Same directory, same provider name, different module contents: the second
    // load must not change what the first session already registered.
    const dir = providerModulesDir();
    mkdirSync(dir, { recursive: true });
    const writeLocal = (hit: string, body: string) =>
      writeFileSync(
        join(dir, "local.ts"),
        [
          "export default {",
          '  name: "local",',
          '  label: "Local",',
          "  search: {",
          "    async run(query) {",
          `      return { query, results: [{ title: "${hit}", url: "https://x.test", snippet: "" }] };`,
          "    },",
          "  },",
          "  fetch: {",
          "    maxBatch: 1,",
          "    async runMany(urls) {",
          `      return urls.map((url) => ({ ok: true, url, response: { text: "${body}" } }));`,
          "    },",
          "  },",
          "};",
          "",
        ].join("\n"),
      );

    writeLocal("first hit", "first body");
    const first = createMockPi();
    await registerWebTools(first.pi);

    writeLocal("second hit", "second body");
    const second = createMockPi();
    await registerWebTools(second.pi);

    // The second load sees a module the first never did; each session executes
    // against its own and reports its own skip list.
    writeFileSync(join(dir, "broken.ts"), 'throw new Error("nope");\n');
    const third = createMockPi();
    await registerWebTools(third.pi);

    expect(await runLocalSearch(first.captured, "local")).toContain("first hit");
    expect(await runLocalSearch(second.captured, "local")).toContain("second hit");
    expect(await showReport(first.captured)).not.toContain("Skipped provider modules");
    expect(await showReport(second.captured)).not.toContain("Skipped provider modules");
    expect(await showReport(third.captured)).toContain("broken.ts");
  });

  describe("a save applies to the running session only when the tool set allows it", () => {
    it("moves an unchanged tool set to the new provider, including web_fetch", async () => {
      writePair();
      writeConfig({ provider: { search: "one", fetch: "one" } });
      const { pi, captured } = createMockPi();
      await registerWebTools(pi);
      expect(await runLocalFetch(captured)).toContain("one body");

      // Same set (both slots on), both slots moved: no restart needed.
      const [saved] = await saveSlots(captured, "Two", "Two", 1);
      expect(saved).toContain("Saved:");

      // A same-set save rebuilds `web_fetch`'s schema, but execution still reads
      // the session's live binding at call time.
      expect(await runLocalFetch(captured)).toContain("two body");
      // No override: this proves the binding moved, not the parameter.
      expect(await runLocalSearch(captured)).toContain("Two hit");
    });

    it("keeps a changed tool set on the old bindings until the next load", async () => {
      writePair();
      // The fetch slot is explicitly off, so the set has one tool to change.
      writeConfig({ provider: { search: "one", fetch: null } });
      const first = createMockPi();
      await registerWebTools(first.pi);
      expect(first.captured.tools.has("web_fetch")).toBe(false);

      // Turning fetch on changes the set; registration cannot follow.
      const [saved] = await saveSlots(first.captured, "Two", "Two", 1);
      expect(saved).toMatch(/Restart Pi/);
      expect(first.captured.tools.has("web_fetch")).toBe(false);
      // No override: the old session still searches with the provider it
      // registered, even though the file now names another one.
      expect(await runLocalSearch(first.captured)).toContain("One hit");

      // A fresh load picks up the set the file now names.
      const second = createMockPi();
      await registerWebTools(second.pi);
      expect(second.captured.tools.has("web_fetch")).toBe(true);
      expect(await runLocalSearch(second.captured)).toContain("Two hit");
      expect(await runLocalFetch(second.captured)).toContain("two body");
    });

    it("leaves the session alone when the config write fails", async () => {
      writePair();
      writeConfig({ provider: { search: "one", fetch: "one" } });
      const { pi, captured } = createMockPi();
      await registerWebTools(pi);

      // A directory at the config path makes the write throw EISDIR.
      rmSync(CONFIG_PATH, { force: true });
      mkdirSync(CONFIG_PATH, { recursive: true });
      try {
        const [failed] = await saveSlots(captured, "One", "Two", 2);
        expect(failed).toMatch(/Failed to save/);
        expect(await runLocalFetch(captured)).toContain("one body");
      } finally {
        rmSync(CONFIG_PATH, { recursive: true, force: true });
      }
    });
  });

  it("reports a module that throws while being imported", async () => {
    const dir = caseDir("broken");
    writeFileSync(join(dir, "broken.ts"), 'throw new Error("nope");\n');

    const { metas, diagnostics } = await loadProviderModules({ dir, builtin: [] });
    expect(metas).toEqual([]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toBe("broken.ts");
    expect(diagnostics[0]?.reason).toBe("import failed");
  });
});
