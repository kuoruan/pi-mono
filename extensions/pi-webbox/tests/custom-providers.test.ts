import { basename, join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createAnswerCallContext,
  createFetchCallContext,
  createSearchCallContext,
} from "#src/catalog/context.ts";
import { loadProviderModules, providerModulesDir } from "#src/catalog/module-loader.ts";
import { BUILTIN_PROVIDERS } from "#src/catalog/registry.ts";
import type {
  FetchBatchCallContext,
  FetchCallContext,
  FetchFormat,
  FetchOperation,
  ProviderCredentials,
  ProviderDefinition,
  ProviderRuntime,
  SearchCallContext,
} from "#src/catalog/types.ts";
import { defineProvider, isBatchFetchOperation } from "#src/catalog/types.ts";
import {
  validateAnswerResponse,
  validateFetchResponse,
  validateSearchResponse,
} from "#src/catalog/validate.ts";
import { resolveProviderByName } from "#src/config/provider-resolution.ts";
import type { FetchContentResult } from "#src/fetch/content.ts";
import { executeFetch } from "#src/fetch/engine.ts";
import type { UrlInterceptor } from "#src/fetch/interceptors/types.ts";
import { prepareProvider } from "#src/runtime/prepare.ts";

import { resetVolume, writeFile } from "./support/memfs.ts";
import { fetchCandidateFor } from "./support/providers.ts";
import { createTestPageFetcher, respondWith, transportCalls } from "./support/transport.ts";

// The directory listing is the only filesystem work the loader does; the
// imports are injected, so a module's contents never have to be real code here.
// The jiti path gets its own suite (`custom-providers-jiti.test.ts`).
vi.mock("node:fs");

const DIR = providerModulesDir();

function writeModules(names: readonly string[]): void {
  for (const name of names) writeFile(join(DIR, name), "export default {};\n");
}

function importFrom(exports: Record<string, unknown>): (path: string) => unknown {
  return (path) => exports[basename(path)];
}

function validateFilterBoundToProvider(
  this: { marker: string },
  filters: { region?: string },
): string {
  return `${this.marker}:${filters.region ?? "none"}`;
}

function searchOnly(
  name: string,
  calls: Array<{ query: string; context: SearchCallContext }> = [],
): ProviderDefinition {
  return {
    name,
    label: name,
    search: {
      run: async (query, context) => {
        calls.push({ query, context });
        return { results: [] };
      },
    },
  };
}

interface TestFetchProvider {
  name: string;
  fetch: FetchOperation;
  creds?: ProviderCredentials;
  runtime?: ProviderRuntime;
}

interface TestFetchOptions {
  format: FetchFormat;
  provider: TestFetchProvider;
  interceptors: UrlInterceptor[];
  signal?: AbortSignal;
}

/**
 * The one-URL fetch pipeline the tests run a module through.
 *
 * @param url - The URL the caller asked for.
 * @param options - Format, provider, cancellation and interceptors.
 * @returns The assembled content.
 */
async function fetchUrlContent(
  url: string,
  options: TestFetchOptions,
): Promise<FetchContentResult> {
  const chain = [
    () => {
      const { provider } = options;
      return fetchCandidateFor(provider.fetch, {
        name: provider.name,
        creds: provider.creds ?? {},
        runtime: provider.runtime ?? { pageFetcher: createTestPageFetcher() },
      });
    },
  ];
  const [result] = await executeFetch([url], {
    format: options.format,
    fresh: false,
    signal: options.signal,
    chain,
    interceptors: options.interceptors,
  });
  if (!result) throw new Error("missing fetch result");
  if (!result.ok) throw result.error;
  return { text: result.text, bodyText: result.text, details: result.details };
}

function preparedFetchProvider(prepared: {
  providerName: string;
  operation: FetchOperation;
  creds: ProviderCredentials;
  runtime: ProviderRuntime;
}): TestFetchProvider {
  return {
    name: prepared.providerName,
    fetch: prepared.operation,
    creds: prepared.creds,
    runtime: prepared.runtime,
  };
}

beforeEach(() => {
  resetVolume();
});

describe("providerModulesDir", () => {
  it("sits beside the config file, outside Pi's extension scan", () => {
    expect(DIR).toMatch(/[\\/]\.pi[\\/]agent[\\/]webbox[\\/]providers$/);
    expect(DIR).not.toContain("extensions");
  });
});

describe("loadProviderModules — scanning", () => {
  it("returns the built-in table untouched when the directory does not exist", async () => {
    expect(await loadProviderModules({ builtin: BUILTIN_PROVIDERS })).toEqual({
      metas: [...BUILTIN_PROVIDERS],
      diagnostics: [],
    });
  });

  it("imports .ts, .mts, .js and .mjs, and nothing else", async () => {
    writeModules([
      "a.ts",
      "b.mts",
      "c.js",
      "d.mjs",
      "e.d.ts",
      "f.json",
      ".hidden.ts",
      "_draft.ts",
      "notes.md",
    ]);
    const imported: string[] = [];
    const result = await loadProviderModules({
      builtin: [],
      importModule: (path) => {
        imported.push(basename(path));
        return { default: searchOnly(basename(path, basename(path).match(/\.[^.]+$/)?.[0])) };
      },
    });

    expect(imported).toEqual(["a.ts", "b.mts", "c.js", "d.mjs"]);
    expect(result.metas.map((meta) => meta.name)).toEqual(["a", "b", "c", "d"]);
  });

  it("reports an unreadable directory instead of throwing", async () => {
    writeFile(join(DIR, "not-a-directory"), "x");
    const result = await loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      dir: join(DIR, "not-a-directory"),
    });
    // memfs raises ENOTDIR here; any read failure other than ENOENT is a diagnostic.
    expect(result.metas).toEqual([...BUILTIN_PROVIDERS]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.reason).toMatch(/cannot read directory/);
  });
});

describe("loadProviderModules — the module contract", () => {
  it("appends a new provider and hands each call its resolved credentials", async () => {
    writeModules(["echo.ts"]);
    const calls: Array<{ query: string; context: SearchCallContext }> = [];
    const result = await loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      importModule: importFrom({ "echo.ts": { default: searchOnly("echo", calls) } }),
    });

    expect(result.metas.map((meta) => meta.name)).toEqual([
      ...BUILTIN_PROVIDERS.map((meta) => meta.name),
      "echo",
    ]);

    const meta = result.metas.find((candidate) => candidate.name === "echo");
    if (!meta?.search) throw new Error("expected a search operation");
    await meta.search.run(
      "pi",
      createSearchCallContext({
        maxResults: 3,
        creds: { apiKey: "secret", baseUrl: "https://echo.test" },
        runtime: {},
      }),
    );

    expect(calls).toEqual([
      {
        query: "pi",
        context: {
          filters: {},
          maxResults: 3,
          signal: undefined,
          creds: { apiKey: "secret", baseUrl: "https://echo.test" },
          runtime: {},
          options: {},
        },
      },
    ]);
    // A module that declares no connection asks the user for nothing.
    expect(meta?.connection).toBeUndefined();
  });

  it("accepts a batch fetch-only module and calls runMany with a full context", async () => {
    writeModules(["fetch.ts"]);
    const calls: Array<{ urls: readonly string[]; context: FetchBatchCallContext }> = [];
    const custom: ProviderDefinition = {
      name: "fetchy",
      label: "Fetchy",
      fetch: {
        maxBatch: 2,
        runMany: async (urls, context) => {
          calls.push({ urls, context });
          return urls.map((url) => ({ ok: true as const, url, response: { text: "body" } }));
        },
      },
    };
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "fetch.ts": { default: custom } }),
    });

    expect(result.metas[0]?.search).toBeUndefined();
    const operation = result.metas[0]?.fetch;
    if (!operation || !isBatchFetchOperation(operation)) {
      throw new Error("expected a batch fetch operation");
    }
    expect(operation.maxBatch).toBe(2);
    const runtime = { pageFetcher: createTestPageFetcher() };
    await expect(
      operation.runMany(
        ["https://x.test"],
        createFetchCallContext({ creds: {}, runtime, format: "raw" }),
      ),
    ).resolves.toEqual([{ ok: true, url: "https://x.test", response: { text: "body" } }]);
    expect(calls[0]).toEqual({
      urls: ["https://x.test"],
      context: {
        format: "raw",
        signal: undefined,
        fetchPage: expect.any(Function),
        creds: { apiKey: undefined, baseUrl: undefined },
        runtime,
        options: {},
      },
    });
  });

  it("accepts a single-URL fetch module and calls run(url, format, context)", async () => {
    writeModules(["single.ts"]);
    const calls: Array<{
      url: string;
      format: FetchFormat;
      context: FetchCallContext;
    }> = [];
    const custom: ProviderDefinition = {
      name: "single",
      label: "Single",
      fetch: {
        async run(url, format, context) {
          calls.push({ url, format, context });
          return { text: `${format}:${url}` };
        },
      },
    };
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "single.ts": { default: custom } }),
    });

    expect(result.metas[0]?.search).toBeUndefined();
    const operation = result.metas[0]?.fetch;
    if (!operation || isBatchFetchOperation(operation)) {
      throw new Error("expected a single-URL fetch operation");
    }
    const runtime = { pageFetcher: createTestPageFetcher() };
    const response = await operation.run(
      "https://x.test",
      "markdown",
      createFetchCallContext({
        creds: { apiKey: "secret" },
        runtime,
        format: "markdown",
      }),
    );
    expect(response).toEqual({ text: "markdown:https://x.test" });
    expect(calls[0]).toEqual({
      url: "https://x.test",
      format: "markdown",
      context: {
        format: "markdown",
        signal: undefined,
        fetchPage: expect.any(Function),
        creds: { apiKey: "secret", baseUrl: undefined },
        runtime,
        options: {},
      },
    });
    expect(prepareProvider(result, {}, { tool: "fetch", bound: "single" }).candidate.maxBatch).toBe(
      1,
    );
  });

  it("takes a bare module object as the export when there is no default", async () => {
    writeModules(["bare.ts"]);
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "bare.ts": searchOnly("bare") }),
    });
    expect(result.metas.map((meta) => meta.name)).toEqual(["bare"]);
  });
});

describe("loadProviderModules — name collisions", () => {
  it("skips a module that claims a built-in name instead of replacing it", async () => {
    // A same-name module would quietly inherit an implementation's credentials
    // and defaults; it is a provider of its own, chosen like any other.
    writeModules(["searxng.ts"]);
    const result = await loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      importModule: importFrom({ "searxng.ts": { default: searchOnly("searxng") } }),
    });

    expect(result.metas).toEqual([...BUILTIN_PROVIDERS]);
    expect(result.diagnostics).toEqual([
      { file: "searxng.ts", reason: 'duplicate provider name "searxng"' },
    ]);
  });

  it("keeps the built-in's declaration untouched by a colliding module", async () => {
    writeModules(["brave.ts"]);
    const result = await loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      importModule: importFrom({
        "brave.ts": {
          default: {
            ...searchOnly("brave"),
            label: "Brave Mirror",
            connection: { apiKey: { required: false } },
          },
        },
      }),
    });

    const brave = result.metas.find((meta) => meta.name === "brave");
    expect(brave?.label).toBe("Brave");
    expect(brave?.connection?.apiKey?.required).toBe(true);
  });
});

const searchRun = async () => ({ results: [] });
const fetchRun = async () => [];

describe("loadProviderModules — skips and diagnostics", () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ["not-an-object", "nope", /not an object/],
    ["no-name", { label: "x", search: { run: searchRun } }, /name must be a non-empty string/],
    ["no-label", { name: "x", search: { run: searchRun } }, /label must be a non-empty string/],
    [
      "no-capability",
      { name: "x", label: "X" },
      /must implement at least one of search, fetch, answer/,
    ],
    [
      "bad-search",
      { name: "x", label: "X", search: 1 },
      /search must be an operation object with run when set/,
    ],
    [
      "bad-search-function",
      { name: "x", label: "X", search: async () => ({ results: [] }) },
      /search must be an operation object with run, not a function/,
    ],
    ["missing-search-run", { name: "x", label: "X", search: {} }, /search\.run must be a function/],
    [
      "bad-search-filters",
      { name: "x", label: "X", search: { run: searchRun, filters: 1 } },
      /search\.filters must be an object when set/,
    ],
    [
      "bad-search-filters-supported-keys-type",
      { name: "x", label: "X", search: { run: searchRun, filters: { supportedKeys: "recency" } } },
      /search\.filters\.supportedKeys must be a non-empty array of filter keys/,
    ],
    [
      "bad-search-filters-supported-keys-empty",
      { name: "x", label: "X", search: { run: searchRun, filters: { supportedKeys: [] } } },
      /search\.filters\.supportedKeys must be a non-empty array of filter keys/,
    ],
    [
      "bad-search-filters-supported-keys-unknown",
      { name: "x", label: "X", search: { run: searchRun, filters: { supportedKeys: ["bogus"] } } },
      /search\.filters\.supportedKeys entries must be one of: recency, includeDomains, excludeDomains, language, region/,
    ],
    [
      "bad-search-filters-supported-keys-duplicate",
      {
        name: "x",
        label: "X",
        search: { run: searchRun, filters: { supportedKeys: ["recency", "recency"] } },
      },
      /search\.filters\.supportedKeys must not repeat "recency"/,
    ],
    [
      "bad-search-filters-validate",
      {
        name: "x",
        label: "X",
        search: { run: searchRun, filters: { supportedKeys: ["recency"], validate: true } },
      },
      /search\.filters\.validate must be a function when set/,
    ],
    [
      "bad-answer",
      { name: "x", label: "X", answer: 1 },
      /answer must be an operation object with run when set/,
    ],
    [
      "bad-answer-function",
      { name: "x", label: "X", answer: async () => ({ answer: "a", citations: [] }) },
      /answer must be an operation object with run, not a function/,
    ],
    ["missing-answer-run", { name: "x", label: "X", answer: {} }, /answer\.run must be a function/],
    [
      "bad-fetch",
      { name: "x", label: "X", fetch: 1 },
      /fetch must be an operation object with run or maxBatch and runMany when set/,
    ],
    [
      "bad-fetch-function",
      { name: "x", label: "X", fetch: async () => [] },
      /fetch must be an operation object with run or maxBatch and runMany, not a function/,
    ],
    [
      "missing-fetch-max-batch",
      { name: "x", label: "X", fetch: { runMany: fetchRun } },
      /fetch\.maxBatch must be a positive safe integer/,
    ],
    [
      "zero-fetch-max-batch",
      { name: "x", label: "X", fetch: { maxBatch: 0, runMany: fetchRun } },
      /fetch\.maxBatch must be a positive safe integer/,
    ],
    [
      "negative-fetch-max-batch",
      { name: "x", label: "X", fetch: { maxBatch: -2, runMany: fetchRun } },
      /fetch\.maxBatch must be a positive safe integer/,
    ],
    [
      "float-fetch-max-batch",
      { name: "x", label: "X", fetch: { maxBatch: 1.5, runMany: fetchRun } },
      /fetch\.maxBatch must be a positive safe integer/,
    ],
    [
      "nan-fetch-max-batch",
      { name: "x", label: "X", fetch: { maxBatch: Number.NaN, runMany: fetchRun } },
      /fetch\.maxBatch must be a positive safe integer/,
    ],
    [
      "infinity-fetch-max-batch",
      { name: "x", label: "X", fetch: { maxBatch: Number.POSITIVE_INFINITY, runMany: fetchRun } },
      /fetch\.maxBatch must be a positive safe integer/,
    ],
    [
      "string-fetch-max-batch",
      { name: "x", label: "X", fetch: { maxBatch: "2", runMany: fetchRun } },
      /fetch\.maxBatch must be a positive safe integer/,
    ],
    [
      "missing-fetch-many",
      { name: "x", label: "X", fetch: { maxBatch: 1 } },
      /fetch\.runMany must be a function/,
    ],
    [
      "old-fetch-batch-run-shape",
      { name: "x", label: "X", fetch: { maxBatch: 1, run: fetchRun } },
      /fetch must declare either run\(url, format, context\) or maxBatch and runMany\(urls, context\), not both/,
    ],
    [
      "old-fetch-single-shape",
      { name: "x", label: "X", fetch: { fetch: fetchRun } },
      /fetch must declare either run\(url, format, context\) or maxBatch and runMany\(urls, context\)/,
    ],
    [
      "old-fetch-many-shape",
      { name: "x", label: "X", fetch: { fetchMany: fetchRun } },
      /fetch must declare either run\(url, format, context\) or maxBatch and runMany\(urls, context\)/,
    ],
    [
      "mixed-fetch-shapes",
      { name: "x", label: "X", fetch: { run: fetchRun, maxBatch: 1, runMany: fetchRun } },
      /fetch must declare either run\(url, format, context\) or maxBatch and runMany\(urls, context\), not both/,
    ],
    [
      "bad-fetch-run",
      { name: "x", label: "X", fetch: { run: 1 } },
      /fetch\.run must be a function when set/,
    ],
    [
      "bad-connection",
      { name: "x", label: "X", connection: 1, search: { run: searchRun } },
      /connection must be an object/,
    ],
    [
      "bad-api-key-block",
      { name: "x", label: "X", connection: { apiKey: 1 }, search: { run: searchRun } },
      /connection.apiKey must be an object/,
    ],
    [
      "bad-required",
      {
        name: "x",
        label: "X",
        connection: { apiKey: { required: "yes" } },
        search: { run: searchRun },
      },
      /connection.apiKey.required must be a boolean/,
    ],
    [
      "bad-env",
      {
        name: "x",
        label: "X",
        connection: { apiKey: { required: true, env: "X" } },
        search: { run: searchRun },
      },
      /connection.apiKey.env must be an array of non-empty strings/,
    ],
    [
      "bad-env-entry",
      {
        name: "x",
        label: "X",
        connection: { apiKey: { required: true, env: ["  "] } },
        search: { run: searchRun },
      },
      /connection.apiKey.env must be an array of non-empty strings/,
    ],
    [
      "bad-default",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { required: false, default: "" } },
        search: { run: searchRun },
      },
      /connection.baseUrl.default must be a non-empty string/,
    ],
    [
      "bad-options",
      { name: "x", label: "X", options: 1, search: { run: searchRun } },
      /options must be an object when set/,
    ],
    [
      "bad-option-block",
      { name: "x", label: "X", options: { model: 1 }, search: { run: searchRun } },
      /options\.model must be an object when set/,
    ],
    [
      "bad-option-env",
      {
        name: "x",
        label: "X",
        options: { model: { env: "MODEL" } },
        search: { run: searchRun },
      },
      /options\.model\.env must be an array of non-empty strings/,
    ],
    [
      "bad-option-default",
      {
        name: "x",
        label: "X",
        options: { model: { default: "  " } },
        search: { run: searchRun },
      },
      /options\.model\.default must be a non-empty string when set/,
    ],
    [
      "bad-split-entry",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { fetch: { required: "yes" } } },
        search: { run: searchRun },
      },
      /connection.baseUrl.fetch.required must be a boolean/,
    ],
    [
      "bad-split-shape",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { search: 1 } },
        search: { run: searchRun },
      },
      /connection.baseUrl.search must be an object/,
    ],
    [
      "missing-required",
      // No capability key and no `required`: the shared form, reported as the
      // field it is missing rather than as a malformed split declaration.
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { default: "https://x.test" } },
        search: { run: searchRun },
      },
      /connection.baseUrl.required must be a boolean/,
    ],
    [
      "mixed-forms",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { required: true, fetch: { required: true } } },
        search: { run: searchRun },
      },
      /connection.baseUrl must not mix a shared declaration with per-capability ones/,
    ],
    [
      "bad-default-scheme",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { required: false, default: "ftp://x.test" } },
        search: { run: searchRun },
      },
      /connection.baseUrl.default must be an http/,
    ],
  ];

  it.each(cases)(
    "skips a module whose export fails validation (%s)",
    async (file, exported, reason) => {
      writeModules([`${file}.ts`]);
      const result = await loadProviderModules({
        builtin: [],
        importModule: importFrom({ [`${file}.ts`]: { default: exported } }),
      });
      expect(result.metas).toEqual([]);
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]?.file).toBe(`${file}.ts`);
      expect(result.diagnostics[0]?.reason).toMatch(reason);
      // A diagnostic names the field, never the value it rejected.
      expect(result.diagnostics[0]?.reason).not.toContain("ftp://");
    },
  );

  it("rejects a filter key array whose iterator yields nothing", async () => {
    const supportedKeys = ["recency"];
    Object.defineProperty(supportedKeys, Symbol.iterator, {
      value: function* () {},
    });
    writeModules(["empty-iterator.ts"]);
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "empty-iterator.ts": {
          default: {
            name: "x",
            label: "X",
            search: { run: searchRun, filters: { supportedKeys } },
          },
        },
      }),
    });
    expect(result.metas).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.reason).toBe(
      "search.filters.supportedKeys must be a non-empty array of filter keys",
    );
  });

  it("snapshots only declared fields from a module with unknown extra fields", async () => {
    writeModules(["extra-fields.ts"]);
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "extra-fields.ts": {
          default: {
            name: "x",
            label: "X",
            extraProviderField: "ignored",
            search: { run: searchRun, extraOperationField: "ignored" },
          },
        },
      }),
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.metas).toHaveLength(1);
    expect(Object.keys(result.metas[0] ?? {})).toEqual(["name", "label", "search"]);
    expect(Object.keys(result.metas[0]?.search ?? {})).toEqual(["run"]);
  });

  it("contains a throwing property read to its own file", async () => {
    // Reading the export is part of the per-file boundary: a getter that throws
    // must not abort the modules after it.
    writeModules(["traps.ts", "good.ts"]);
    const trap = {
      get name(): string {
        throw new Error("getter exploded");
      },
    };
    const result = await loadProviderModules({
      builtin: [],
      importModule: (path) =>
        basename(path) === "traps.ts" ? { default: trap } : { default: searchOnly("good") },
    });

    expect(result.metas.map((meta) => meta.name)).toEqual(["good"]);
    expect(result.diagnostics).toEqual([{ file: "traps.ts", reason: "import failed" }]);
  });

  it("reads the export once and never touches it again", async () => {
    // Assembly and every later adapter build work from the snapshot taken inside
    // the per-file boundary, so a getter that throws on a second read cannot
    // fail registration or a call.
    writeModules(["once.ts"]);
    const reads = new Map<string, number>();
    const guarded = (field: string, value: unknown) => ({
      enumerable: true,
      get() {
        const count = (reads.get(field) ?? 0) + 1;
        reads.set(field, count);
        if (count > 1) throw new Error(`${field} read twice`);
        return value;
      },
    });
    const provider: Record<string, unknown> = { name: "once", label: "Once" };
    const operationRecord: Record<string, unknown> = {};
    Object.defineProperty(
      operationRecord,
      "run",
      guarded("run", async () => ({ results: [] })),
    );
    Object.defineProperty(provider, "search", guarded("search", operationRecord));

    const operation = (
      await loadProviderModules({
        builtin: [],
        importModule: importFrom({ "once.ts": { default: provider } }),
      })
    ).metas[0]?.search;
    if (!operation) throw new Error("expected a search operation");

    await expect(
      operation.run("q", createSearchCallContext({ creds: {}, runtime: {}, maxResults: 1 })),
    ).resolves.toEqual({ results: [] });
    expect(reads.get("search")).toBe(1);
    expect(reads.get("run")).toBe(1);
  });

  it("reads search.filters once and binds validate to the provider", async () => {
    writeModules(["filtered.ts"]);
    const reads = new Map<string, number>();
    const counted = (field: string, value: unknown) => ({
      enumerable: true,
      get() {
        reads.set(field, (reads.get(field) ?? 0) + 1);
        return value;
      },
    });
    const policy: Record<string, unknown> = {};
    Object.defineProperty(policy, "supportedKeys", counted("supportedKeys", ["region"]));
    Object.defineProperty(policy, "validate", counted("validate", validateFilterBoundToProvider));
    const provider = {
      name: "filtered",
      label: "Filtered",
      marker: "mine",
      search: { run: searchRun, filters: policy },
    };
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "filtered.ts": { default: provider } }),
    });

    expect(result.metas).toHaveLength(1);
    const filters = result.metas[0]?.search?.filters;
    expect(filters?.supportedKeys).toEqual(["region"]);
    expect(filters?.validate?.({ region: "us" })).toBe("mine:us");
    expect(reads.get("supportedKeys")).toBe(1);
    expect(reads.get("validate")).toBe(1);
  });

  it("reads connection.apiKey.required once", async () => {
    writeModules(["key-once.ts"]);
    let reads = 0;
    const apiKey = Object.defineProperty({ env: ["ONCE_KEY"] }, "required", {
      enumerable: true,
      get() {
        reads++;
        if (reads > 1) throw new Error("required read twice");
        return true;
      },
    });
    const provider = {
      name: "key-once",
      label: "Key Once",
      connection: { apiKey },
      search: { run: async () => ({ results: [] }) },
    };
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "key-once.ts": { default: provider } }),
    });

    expect(result.metas).toHaveLength(1);
    expect(result.metas[0]?.connection?.apiKey?.required).toBe(true);
    expect(reads).toBe(1);
  });

  it("snapshots a single-URL fetch operation once", async () => {
    writeModules(["once-fetch.ts"]);
    const reads = new Map<string, number>();
    const once = (field: string, value: unknown) => ({
      enumerable: true,
      get() {
        const count = (reads.get(field) ?? 0) + 1;
        reads.set(field, count);
        if (count > 1) throw new Error(`${field} read twice`);
        return value;
      },
    });
    const fetchOperation: Record<string, unknown> = {};
    Object.defineProperty(
      fetchOperation,
      "run",
      once("run", async () => ({ text: "ok" })),
    );
    const provider: Record<string, unknown> = { name: "once-fetch", label: "Once Fetch" };
    Object.defineProperty(provider, "fetch", once("fetch-op", fetchOperation));

    const loaded = (
      await loadProviderModules({
        builtin: [],
        importModule: importFrom({ "once-fetch.ts": { default: provider } }),
      })
    ).metas[0];

    expect(loaded?.fetch).toBeDefined();
    expect(reads.get("fetch-op")).toBe(1);
    expect(reads.get("run")).toBe(1);
  });

  it("never repeats another module's error text", async () => {
    // The message is another module's; it can carry a URL or a token.
    writeModules(["noisy.ts"]);
    const secret = "sk-live-5142";
    const result = await loadProviderModules({
      builtin: [],
      importModule: () => {
        throw new Error(`request to https://x.test/?key=${secret} failed`);
      },
    });

    expect(result.diagnostics[0]?.reason).toBe("import failed");
  });

  it("rejects an ES module that only has named exports", async () => {
    // Named exports are not a provider, and a module that forgets `default`
    // must be reported rather than half-accepted.
    writeModules(["named.ts"]);
    const result = await loadProviderModules({
      builtin: [],
      importModule: () => ({
        __esModule: true,
        name: "named",
        label: "Named",
        search: { run: async () => ({ results: [] }) },
      }),
    });

    expect(result.metas).toEqual([]);
    expect(result.diagnostics).toEqual([{ file: "named.ts", reason: "import failed" }]);
  });

  it("hands a module the documented credential shape, not the built-in empty string", async () => {
    writeModules(["nokey.ts"]);
    const calls: Array<{ query: string; context: SearchCallContext }> = [];
    const operation = (
      await loadProviderModules({
        builtin: [],
        importModule: importFrom({ "nokey.ts": { default: searchOnly("nokey", calls) } }),
      })
    ).metas[0]?.search;
    if (!operation) throw new Error("expected a search operation");
    await operation.run(
      "q",
      createSearchCallContext({ creds: { apiKey: "" }, runtime: {}, maxResults: 1 }),
    );

    expect(calls[0]?.context.creds).toEqual({ apiKey: undefined, baseUrl: undefined });
  });

  it("calls a module's methods with the module as their receiver", async () => {
    // The module is used as written, never replaced by a metadata copy, so
    // `this` inside a method is the provider the author wrote.
    writeModules(["receiver.ts"]);
    const provider = {
      name: "receiver",
      label: "Receiver",
      marker: "mine",
      search: {
        async run(this: { marker: string }) {
          return { results: [{ title: this.marker, url: "https://x.test", snippet: "" }] };
        },
      },
    };
    const operation = (
      await loadProviderModules({
        builtin: [],
        importModule: importFrom({ "receiver.ts": { default: provider } }),
      })
    ).metas[0]?.search;
    if (!operation) throw new Error("expected a search operation");

    expect(
      (await operation.run("q", createSearchCallContext({ creds: {}, runtime: {}, maxResults: 1 })))
        .results[0]?.title,
    ).toBe("mine");
  });

  it("keeps a class instance's prototype methods and private fields", async () => {
    writeModules(["cls.ts"]);
    class ClassProvider {
      readonly name = "cls";
      readonly label = "Cls";
      readonly #prefix = "kept";
      search = {
        run: async (query: string) => {
          const title = `${this.describe(query)}`;
          return { results: [{ title, url: "https://x.test", snippet: "" }] };
        },
      };
      describe(query: string): string {
        return `${this.#prefix}:${query}`;
      }
    }
    const operation = (
      await loadProviderModules({
        builtin: [],
        importModule: importFrom({ "cls.ts": { default: new ClassProvider() } }),
      })
    ).metas[0]?.search;
    if (!operation) throw new Error("expected a search operation");

    expect(
      (await operation.run("q", createSearchCallContext({ creds: {}, runtime: {}, maxResults: 1 })))
        .results[0]?.title,
    ).toBe("kept:q");
  });

  it("trims a padded module name where the name is used, not in the module", async () => {
    writeModules(["pad.ts"]);
    const provider = { ...searchOnly("pad"), name: " pad ", label: " Padded " };
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "pad.ts": { default: provider } }),
    });

    expect(result.metas.map((meta) => meta.name)).toEqual(["pad"]);
    expect(result.metas[0]?.label).toBe("Padded");
    expect(provider.name).toBe(" pad ");
  });

  it("records an import failure and keeps loading the next file", async () => {
    writeModules(["broken.ts", "good.ts"]);
    const result = await loadProviderModules({
      builtin: [],
      importModule: (path) => {
        if (basename(path) === "broken.ts") throw new Error("boom");
        return { default: searchOnly("good") };
      },
    });

    expect(result.metas.map((meta) => meta.name)).toEqual(["good"]);
    expect(result.diagnostics).toEqual([{ file: "broken.ts", reason: "import failed" }]);
  });

  it("keeps the first module when two declare the same name", async () => {
    writeModules(["a.ts", "b.ts"]);
    const result = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "a.ts": { default: searchOnly("same") },
        "b.ts": { default: searchOnly("same") },
      }),
    });

    expect(result.metas.map((meta) => meta.name)).toEqual(["same"]);
    expect(result.diagnostics).toEqual([
      { file: "b.ts", reason: 'duplicate provider name "same"' },
    ]);
  });
});

describe("a load builds its own catalog", () => {
  it("returns the merged catalog and the diagnostics for what it skipped", async () => {
    writeModules(["good.ts", "bad.ts", "brave.ts"]);
    const catalog = await loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      importModule: importFrom({
        "good.ts": { default: searchOnly("good") },
        "bad.ts": { default: { name: "", label: "" } },
        "brave.ts": { default: searchOnly("brave") },
      }),
    });

    expect(catalog.metas.map((meta) => meta.name)).toEqual([
      ...BUILTIN_PROVIDERS.map((meta) => meta.name),
      "good",
    ]);
    expect(catalog.diagnostics).toEqual([
      { file: "bad.ts", reason: "name must be a non-empty string" },
      { file: "brave.ts", reason: 'duplicate provider name "brave"' },
    ]);
  });

  it("builds a fresh catalog per call instead of installing one", async () => {
    // Loads in one process must not read each other's providers.
    writeModules(["one.ts"]);
    const first = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "one.ts": { default: searchOnly("one") } }),
    });
    const second = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "one.ts": { default: searchOnly("two") } }),
    });

    expect(first.metas.map((meta) => meta.name)).toEqual(["one"]);
    expect(second.metas.map((meta) => meta.name)).toEqual(["two"]);
  });
});

describe("ProviderDefinition — capability types", () => {
  it("keeps each declared capability and supports both fetch shapes", async () => {
    const search = defineProvider({
      name: "x",
      label: "X",
      search: {
        async run(query: string, _context: SearchCallContext) {
          return { results: [{ title: query, url: "https://x.test", snippet: "" }] };
        },
      },
    });
    const both: ProviderDefinition = {
      name: "y",
      label: "Y",
      search: {
        async run() {
          return { results: [] };
        },
      },
      fetch: {
        maxBatch: 2,
        async runMany(urls, _context) {
          return urls.map((url) => ({ ok: true as const, url, response: { text: "" } }));
        },
      },
    };
    const single: ProviderDefinition = {
      name: "s",
      label: "S",
      fetch: {
        async run(url, _format, _context) {
          return { text: url };
        },
      },
    };
    const answering: ProviderDefinition = {
      name: "z",
      label: "Z",
      answer: {
        async run() {
          return { answer: "", citations: [] };
        },
      },
      search: {
        async run() {
          return { results: [] };
        },
      },
    };

    expect(answering.name).toBe("z");
    expect(both.name).toBe("y");
    if (!both.fetch || !isBatchFetchOperation(both.fetch)) {
      throw new Error("expected a batch fetch operation");
    }
    expect(both.fetch.maxBatch).toBe(2);
    expect(isBatchFetchOperation(both.fetch)).toBe(true);
    expect(isBatchFetchOperation(single.fetch!)).toBe(false);
    if (!search.search) throw new Error("expected a search operation");
    expect(
      await search.search.run(
        "q",
        createSearchCallContext({ maxResults: 1, creds: {}, runtime: {} }),
      ),
    ).toEqual({
      results: [{ title: "q", url: "https://x.test", snippet: "" }],
    });
  });
});

/**
 * Loads one module through the injected importer.
 *
 * @param exported - The module's default export.
 * @returns The catalog the loader produced.
 */
async function loadAnswerModule(exported: unknown) {
  writeModules(["answering.ts"]);
  return await loadProviderModules({
    builtin: [],
    importModule: importFrom({ "answering.ts": { default: exported } }),
  });
}

describe("a module that answers", () => {
  it("declares the answer capability and nothing else", async () => {
    const catalog = await loadAnswerModule({
      name: "answering",
      label: "Answering",
      answer: { run: async () => ({ answer: "a", citations: [] }) },
    });
    expect(catalog.metas[0]?.search).toBeUndefined();
    expect(catalog.metas[0]?.fetch).toBeUndefined();
    expect(catalog.metas[0]?.answer?.run).toEqual(expect.any(Function));
  });

  it("declares an answer operation only, so no other tool can pick it", async () => {
    const meta = (
      await loadAnswerModule({
        name: "answering",
        label: "Answering",
        answer: { run: async () => ({ answer: "a", citations: [] }) },
      })
    ).metas[0];
    expect(meta?.search).toBeUndefined();
    expect(meta?.fetch).toBeUndefined();
    expect(meta?.answer?.run).toEqual(expect.any(Function));
  });

  it("carries search and answer together", async () => {
    const catalog = await loadAnswerModule({
      name: "answering",
      label: "Answering",
      search: { run: async () => ({ results: [] }) },
      answer: { run: async () => ({ answer: "a", citations: [] }) },
    });
    expect(catalog.metas[0]?.search).toBeDefined();
    expect(catalog.metas[0]?.fetch).toBeUndefined();
    expect(catalog.metas[0]?.answer).toBeDefined();
  });

  it("hands the module this call's credentials", async () => {
    const seen: unknown[] = [];
    const operation = (
      await loadAnswerModule({
        name: "answering",
        label: "Answering",
        connection: { apiKey: { required: true, env: ["ANSWERING_KEY"] } },
        answer: {
          run: async (query: string, context: { creds: unknown }) => {
            seen.push({ query, creds: context.creds });
            return { answer: query, citations: [] };
          },
        },
      })
    ).metas[0]?.answer;
    if (!operation) throw new Error("expected an answer operation");

    await operation.run("q", createAnswerCallContext({ creds: { apiKey: "secret" }, runtime: {} }));
    expect(seen).toEqual([{ query: "q", creds: { apiKey: "secret", baseUrl: undefined } }]);
  });

  it("rejects an answer the tool cannot render", async () => {
    const operation = (
      await loadAnswerModule({
        name: "answering",
        label: "Answering",
        answer: { run: async () => ({ answer: "a", citations: "x" }) },
      })
    ).metas[0]?.answer;
    if (!operation) throw new Error("expected an answer operation");
    const response = await operation.run("q", createAnswerCallContext({ creds: {}, runtime: {} }));

    expect(() => validateAnswerResponse("answering", response)).toThrow(
      'Provider "answering" returned an invalid answer response (citations is not an array)',
    );
  });

  it("names the citation field that is wrong", async () => {
    const operation = (
      await loadAnswerModule({
        name: "answering",
        label: "Answering",
        answer: { run: async () => ({ answer: "a", citations: [{ title: "t" }] }) },
      })
    ).metas[0]?.answer;
    if (!operation) throw new Error("expected an answer operation");
    const response = await operation.run("q", createAnswerCallContext({ creds: {}, runtime: {} }));

    expect(() => validateAnswerResponse("answering", response)).toThrow(
      'Provider "answering" returned an invalid answer response (citations[0].url is not a string)',
    );
  });

  it("snapshots response fields once and forwards extra fields", () => {
    let citationReads = 0;
    const answer = { answer: "a" } as Record<string, unknown>;
    Object.defineProperty(answer, "citations", {
      enumerable: true,
      get() {
        citationReads++;
        if (citationReads > 1) throw new Error("citations read twice");
        return [{ url: "https://a.test" }];
      },
    });
    Object.defineProperty(answer, "extra", {
      enumerable: true,
      get() {
        return "kept";
      },
    });
    expect(validateAnswerResponse("answering", answer)).toEqual({
      answer: "a",
      citations: [{ url: "https://a.test" }],
      extra: "kept",
    });
    expect(citationReads).toBe(1);

    let resultReads = 0;
    const search = {} as Record<string, unknown>;
    Object.defineProperty(search, "results", {
      enumerable: true,
      get() {
        resultReads++;
        if (resultReads > 1) throw new Error("results read twice");
        return [{ title: "t", url: "https://a.test", snippet: "s" }];
      },
    });
    expect(validateSearchResponse("shape", search)).toEqual({
      results: [{ title: "t", url: "https://a.test", snippet: "s" }],
    });
    expect(resultReads).toBe(1);

    let binaryReads = 0;
    const fetched = { text: "ok" } as Record<string, unknown>;
    Object.defineProperty(fetched, "binary", {
      enumerable: true,
      get() {
        binaryReads++;
        if (binaryReads > 1) throw new Error("binary read twice");
        return undefined;
      },
    });
    expect(validateFetchResponse("shape", fetched)).toEqual({ text: "ok" });
    expect(binaryReads).toBe(1);
  });

  it("drops duplicate answer citations and rejects an empty URL", () => {
    expect(
      validateAnswerResponse("answering", {
        answer: "a",
        citations: [
          { url: "https://a.test", title: "A" },
          { url: "https://a.test", title: "Duplicate" },
        ],
      }),
    ).toEqual({ answer: "a", citations: [{ url: "https://a.test", title: "A" }] });
    expect(() =>
      validateAnswerResponse("answering", { answer: "a", citations: [{ url: "   " }] }),
    ).toThrow(
      'Provider "answering" returned an invalid answer response (citations[0].url is empty)',
    );
  });
});

/**
 * Runs a `search` that returns `response` through the validation boundary the
 * tools use.
 *
 * @param response - The value the module's `search` resolves with.
 * @returns The validated response.
 */
async function searchWith(response: unknown) {
  writeModules(["shape.ts"]);
  const operation = (
    await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "shape.ts": {
          default: {
            name: "shape",
            label: "Shape",
            search: { run: async () => response },
          },
        },
      }),
    })
  ).metas[0]?.search;
  if (!operation) throw new Error("expected a search operation");
  const result = await operation.run(
    "q",
    createSearchCallContext({ creds: {}, runtime: {}, maxResults: 1 }),
  );
  return validateSearchResponse("shape", result);
}

describe("the adapter checks the response the host will render", () => {
  it("accepts an empty result list", async () => {
    await expect(searchWith({ results: [] })).resolves.toEqual({ results: [] });
  });

  it("rejects a response that is not an object", async () => {
    await expect(searchWith("nope")).rejects.toThrow(
      'Provider "shape" returned an invalid search response (expected an object)',
    );
  });

  it("rejects results that are not an array", async () => {
    await expect(searchWith({ results: "x" })).rejects.toThrow(
      'Provider "shape" returned an invalid search response (results is not an array)',
    );
  });

  it("names the offending field", async () => {
    await expect(searchWith({ results: [{ title: "t", url: 42, snippet: "" }] })).rejects.toThrow(
      'Provider "shape" returned an invalid search response (results[0].url is not a string)',
    );
  });

  it("rejects a fetch response without text, and never falls back", async () => {
    writeModules(["body.ts"]);
    const meta = (
      await loadProviderModules({
        builtin: [],
        importModule: importFrom({
          "body.ts": {
            default: {
              name: "body",
              label: "Body",
              fetch: {
                maxBatch: 1,
                runMany: async (urls: readonly string[]) =>
                  urls.map((url) => ({ ok: true as const, url, response: { title: "t" } })),
              },
            },
          },
        }),
      })
    ).metas[0];
    if (!meta?.fetch) throw new Error("expected a fetch operation");

    await expect(
      fetchUrlContent("https://x.test", {
        format: "text",
        provider: { name: meta.name, fetch: meta.fetch },
        interceptors: [],
      }),
    ).rejects.toThrow('Provider "body" returned an invalid fetch response (text is not a string)');
  });
});

// The pipeline, not just the adapter: a module whose `fetch` misbehaves must
// not cause a second request against the target URL.
/**
 * Loads one module and returns the fetch-capable provider the tool would use.
 *
 * @param fetchImpl - The module's `runMany`, as the author would write it.
 * @returns The loaded provider definition with its batch fetch operation.
 */
async function loadFetchProvider(
  fetchImpl: (urls: readonly string[], context: FetchBatchCallContext) => Promise<unknown>,
): Promise<TestFetchProvider> {
  writeModules(["fetching.ts"]);
  const meta = (
    await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "fetching.ts": {
          default: {
            name: "fetching",
            label: "Fetching",
            fetch: { maxBatch: 1, runMany: fetchImpl },
          },
        },
      }),
    })
  ).metas[0];
  if (!meta?.fetch || !isBatchFetchOperation(meta.fetch)) {
    throw new Error("expected a batch fetch operation");
  }
  return { name: meta.name, fetch: meta.fetch };
}

describe("a user provider that declares one base URL per capability", () => {
  it("loads the split declaration and resolves each half only for its tool", async () => {
    writeModules(["split.ts"]);
    const catalog = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "split.ts": {
          default: {
            name: "split",
            label: "Split",
            connection: { baseUrl: { fetch: { required: true, env: ["SPLIT_READER_URL"] } } },
            search: { run: async () => ({ results: [] }) },
            fetch: { maxBatch: 1, runMany: async () => [] },
          },
        },
      }),
    });

    expect(catalog.metas[0]?.connection?.baseUrl).toEqual({
      fetch: { required: true, env: ["SPLIT_READER_URL"] },
    });
    // Search declares no URL, so a configured one is never handed to it; the
    // fetch half resolves from its own variable.
    process.env.SPLIT_READER_URL = "http://split.test:3000";
    expect(
      resolveProviderByName(catalog, "split", {
        baseUrls: { split: "http://cfg.test" },
      })?.connection("search").baseUrl,
    ).toEqual({
      source: "unset",
    });
    expect(resolveProviderByName(catalog, "split", {})?.connection("fetch").baseUrl).toEqual({
      value: "http://split.test:3000",
      source: "env",
      envVar: "SPLIT_READER_URL",
    });
    delete process.env.SPLIT_READER_URL;
  });
});

describe("a user provider with an unusable base URL", () => {
  it("is never called, and the reason keeps the tier that supplied it", async () => {
    writeModules(["opt.ts"]);
    const calls = vi.fn<(urls: readonly string[]) => Promise<unknown>>(async () => []);
    const catalog = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "opt.ts": {
          default: {
            name: "opt",
            label: "Opt",
            connection: { baseUrl: { required: false, env: ["OPT_URL"] } },
            fetch: { maxBatch: 1, runMany: calls },
          },
        },
      }),
    });

    expect(() =>
      prepareProvider(
        catalog,
        { baseUrls: { opt: "ftp://opt.test" } },
        {
          tool: "fetch",
          bound: "opt",
        },
      ),
    ).toThrow('Provider "opt" needs a valid http(s) base URL.');
    expect(calls).not.toHaveBeenCalled();
    expect(
      resolveProviderByName(catalog, "opt", {
        baseUrls: { opt: "ftp://opt.test" },
      })?.connection("search").baseUrl,
    ).toMatchObject({
      source: "config",
      problem: "invalidUrl",
    });
  });
});

describe("a user provider's injected input", () => {
  it("carries the call's facts and one page delegation, no HTTP client", async () => {
    // Pinned deliberately: the extension injects no router of its own, so a
    // module calls `globalThis.fetch` for its own API. `fetchPage` is the one
    // addition, and it takes an explicit http(s) URL.
    let seen: { urls?: readonly string[]; format?: FetchFormat; contextKeys?: string[] } = {};
    const provider = await loadFetchProvider((urls, context) => {
      seen = {
        urls,
        format: context.format,
        contextKeys: Object.keys(context).toSorted(),
      };
      return Promise.resolve(
        urls.map((url) => ({ ok: true as const, url, response: { text: "" } })),
      );
    });

    await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider,
      interceptors: [],
    });

    expect(seen.urls).toEqual(["https://example.com/page"]);
    expect(seen.format).toBe("text");
    expect(seen.contextKeys).toEqual([
      "creds",
      "fetchPage",
      "format",
      "options",
      "runtime",
      "signal",
    ]);
  });

  it("gives search no page delegation — it has no page", async () => {
    const calls: Array<{ query: string; context: SearchCallContext }> = [];
    writeModules(["searching.ts"]);
    const catalog = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "searching.ts": { default: searchOnly("searching", calls) },
      }),
    });
    const prepared = prepareProvider(catalog, {}, { tool: "search", bound: "searching" });
    await prepared.operation.run(
      "q",
      createSearchCallContext({
        maxResults: 3,
        creds: prepared.creds,
        runtime: prepared.runtime,
      }),
    );

    // The query is positional; the context carries only this call's parameters,
    // with no cancellation requested and no page delegation.
    expect(calls[0]).toEqual({
      query: "q",
      context: {
        filters: {},
        maxResults: 3,
        signal: undefined,
        creds: { apiKey: undefined, baseUrl: undefined },
        runtime: { pageFetcher: undefined, proxy: { kind: "direct" } },
        options: {},
      },
    });
  });
});

const modelProvider = (seen: Array<Record<string, string>>): ProviderDefinition => ({
  name: "optioned",
  label: "Optioned",
  options: {
    model: { env: ["OPTIONED_MODEL"], default: "default-model" },
    mode: { default: "fast" },
    unset: { env: ["OPTIONED_UNSET"] },
  },
  search: {
    run: async (_query, context) => {
      seen.push({ ...context.options });
      return { results: [] };
    },
  },
});

describe("provider options", () => {
  it("loads the declared options as a snapshot", async () => {
    writeModules(["optioned.ts"]);
    const catalog = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "optioned.ts": { default: modelProvider([]) } }),
    });

    expect(catalog.metas[0]?.options).toEqual({
      model: { env: ["OPTIONED_MODEL"], default: "default-model" },
      mode: { env: [], default: "fast" },
      unset: { env: ["OPTIONED_UNSET"] },
    });
  });

  it("resolves env over config over default and injects only declared options", async () => {
    writeModules(["optioned.ts"]);
    const seen: Array<Record<string, string>> = [];
    const catalog = await loadProviderModules({
      builtin: [],
      importModule: importFrom({ "optioned.ts": { default: modelProvider(seen) } }),
    });
    const config = {
      options: {
        optioned: {
          model: "from-config",
          mode: "from-config-mode",
          undeclared: "ignored",
        },
      },
    };

    const configured = prepareProvider(catalog, config, {
      tool: "search",
      bound: "optioned",
      env: {},
    });
    await configured.operation.run(
      "q",
      createSearchCallContext({
        maxResults: 1,
        creds: configured.creds,
        runtime: configured.runtime,
        optionsValues: configured.options,
      }),
    );
    expect(configured.options).toEqual({ model: "from-config", mode: "from-config-mode" });
    expect(seen[0]).toEqual({ model: "from-config", mode: "from-config-mode" });

    const fromEnv = prepareProvider(catalog, config, {
      tool: "search",
      bound: "optioned",
      env: { OPTIONED_MODEL: "from-env" },
    });
    expect(fromEnv.options).toEqual({ model: "from-env", mode: "from-config-mode" });

    const defaults = prepareProvider(
      catalog,
      {},
      {
        tool: "search",
        bound: "optioned",
        env: {},
      },
    );
    expect(defaults.options).toEqual({ model: "default-model", mode: "fast" });
  });
});

describe("a user provider delegating to fetchPage", () => {
  it("reaches the same plain-HTTP pipeline the http provider uses", async () => {
    respondWith(
      new Response("<html><body><p>plain body</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      const response = await fetchPage(url);
      return [{ ok: true as const, url, response }];
    });

    const result = await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider,
      interceptors: [],
    });

    expect(result.text).toContain("plain body");
    expect(transportCalls.map((call) => call.url)).toEqual(["https://example.com/page"]);
  });

  it("stays bound to this call's URL, raw flag and signal", async () => {
    respondWith(
      new Response("<html><body><p>raw body</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const controller = new AbortController();
    const seen = vi.fn<() => void>();
    const provider = await loadFetchProvider(async (urls, context) => {
      const { fetchPage, signal } = context;
      // The module's call carries its own facts...
      seen();
      const url = urls[0]!;
      expect(url).toBe("https://example.com/page?a=1");
      expect(context.format).toBe("text");
      expect(signal).toBe(controller.signal);
      // ...and the delegation may override the request.
      const response = await fetchPage(url, { format: "raw" });
      return [{ ok: true as const, url, response }];
    });

    const result = await fetchUrlContent("https://example.com/page?a=1", {
      format: "text",
      signal: controller.signal,
      provider,
      interceptors: [],
    });

    expect(seen).toHaveBeenCalledTimes(1);
    // `format: "raw"` on the delegation keeps the page's markup rather than
    // the extracted text: same URL, same signal, one request.
    expect(result.text).toContain("<p>raw body</p>");
    expect(transportCalls).toHaveLength(1);
    expect(transportCalls[0]?.signal).toBe(controller.signal);
  });

  it("keeps the call's format and signal when the module passes no override", async () => {
    // `raw` and the caller's signal survive an argument-less delegation: both
    // are bound to the call, not defaulted.
    respondWith(
      new Response("<html><body><p>raw body</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const controller = new AbortController();
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      const response = await fetchPage(url);
      return [{ ok: true as const, url, response }];
    });

    const result = await fetchUrlContent("https://example.com/page", {
      format: "raw",
      signal: controller.signal,
      provider,
      interceptors: [],
    });
    expect(transportCalls[0]?.signal).toBe(controller.signal);

    // Raw means the markup survives extraction; the header block stays.
    expect(result.text).toContain("<p>raw body</p>");
    expect(result.details.contentType).toBe("text/html");
    expect(transportCalls.map((call) => call.url)).toEqual(["https://example.com/page"]);
  });

  it("hands the module's Markdown override to the page fetcher", async () => {
    respondWith(
      new Response('<html><body><h1>Title</h1><p><a href="/x">link</a></p></body></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      const response = await fetchPage(url, { format: "markdown" });
      return [{ ok: true as const, url, response }];
    });

    const result = await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider,
      interceptors: [],
    });

    expect(result.text).toContain("# Title");
    expect(result.text).toContain("(https://example.com/x)");
    expect(transportCalls).toHaveLength(1);
  });

  it("propagates a failed delegation, with that one request", async () => {
    // The delegated request itself fails: the error is the call's answer, and
    // the host does not retry it.
    respondWith(new Response("nope", { status: 503 }));
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      const response = await fetchPage(url);
      return [{ ok: true as const, url, response }];
    });

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow(/503/);

    expect(transportCalls).toHaveLength(1);
  });

  it("is not retried by the host after the module rejects", async () => {
    const calls = vi.fn<() => Promise<unknown>>(async () => {
      throw new Error("module says no");
    });
    const provider = await loadFetchProvider(calls);

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow("module says no");

    expect(calls).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
  });
});

describe("a user provider inside fetchUrlContent", () => {
  it("reports a response without text, once, with no fallback request", async () => {
    const calls = vi.fn<(urls: readonly string[]) => Promise<unknown>>(async () => []);
    const provider = await loadFetchProvider(async (urls) => {
      await calls(urls);
      return urls.map((url) => ({
        ok: true as const,
        url,
        response: { title: "no body" },
      }));
    });

    await expect(
      fetchUrlContent("https://example.com/page", {
        format: "text",
        provider,
        interceptors: [],
      }),
    ).rejects.toThrow(
      'Provider "fetching" returned an invalid fetch response (text is not a string)',
    );

    // One call to the module, and the generic HTTP tier never ran. The suite's
    // transport is the counting stub (see the mock above), so a fallback would
    // appear here.
    expect(calls).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
  });

  it("propagates a cancellation without falling back", async () => {
    // The module sees the call's `signal`, and rejecting from it is the module's
    // answer — the pipeline must report that rather than fetch the URL itself.
    const calls = vi.fn<
      (urls: readonly string[], context: FetchBatchCallContext) => Promise<unknown>
    >(
      (_urls, { signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError")),
          );
        }),
    );
    const provider = await loadFetchProvider(calls);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 0);

    await expect(
      fetchUrlContent("https://example.com/page", {
        format: "text",
        signal: controller.signal,
        provider,
        interceptors: [],
      }),
    ).rejects.toThrow(/aborted/i);

    expect(calls).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
  });
});

describe("custom headers reaching a module", () => {
  it("resolves the config per provider, keeping api and target apart", async () => {
    respondWith(
      new Response("<p>page</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    writeModules(["scoped.ts"]);
    const seen: ProviderCredentials[] = [];
    const catalog = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "scoped.ts": {
          default: {
            name: "scoped",
            label: "Scoped",
            fetch: {
              maxBatch: 1,
              runMany: async (urls: readonly string[], context: FetchBatchCallContext) => {
                seen.push(context.creds);
                const url = urls[0]!;
                const response = await context.fetchPage(url);
                return [{ ok: true as const, url, response }];
              },
            },
          },
        },
      }),
    });
    const config = {
      headers: {
        scoped: {
          api: { "X-Api-Key": "api-value" },
          target: { "https://example.com": { "X-Target": "target-value" } },
        },
      },
    };
    const prepared = prepareProvider(catalog, config, {
      tool: "fetch",
      bound: "scoped",
      pageFetcher: createTestPageFetcher(),
    });
    if (!isBatchFetchOperation(prepared.operation)) throw new Error("expected batch fetch");

    await prepared.operation.runMany(
      ["https://example.com/page"],
      createFetchCallContext({
        creds: prepared.creds,
        runtime: prepared.runtime,
        format: "text",
      }),
    );

    expect(seen[0]?.headers?.api).toEqual({ "X-Api-Key": "api-value" });
    // The page it delegates gets the target header, and none of the api ones.
    expect(transportCalls[0]?.headers["X-Target"]).toBe("target-value");
    expect(transportCalls[0]?.headers["X-Api-Key"]).toBeUndefined();
  });
});

describe("a module's fetchPage options", () => {
  it("fetches the URL it is given instead of the call's", async () => {
    respondWith(
      new Response("<p>other</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      const response = await fetchPage("https://other.test/elsewhere");
      return [{ ok: true as const, url, response }];
    });

    const result = await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider,
      interceptors: [],
    });

    expect(transportCalls.map((call) => call.url)).toEqual(["https://other.test/elsewhere"]);
    expect(result.text).toContain("other");
  });

  it("adds the headers it is given, over the configured target ones", async () => {
    respondWith(
      new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    writeModules(["headered.ts"]);
    const catalog = await loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "headered.ts": {
          default: {
            name: "headered",
            label: "Headered",
            fetch: {
              maxBatch: 1,
              runMany: async (urls: readonly string[], context: FetchBatchCallContext) => {
                const url = urls[0]!;
                const response = await context.fetchPage(url, {
                  headers: { "X-Extra": "extra", "X-Shared": "module" },
                });
                return [{ ok: true as const, url, response }];
              },
            },
          },
        },
      }),
    });
    const prepared = prepareProvider(
      catalog,
      {
        headers: {
          headered: {
            target: { "https://example.com": { "X-Shared": "config", "X-Configured": "yes" } },
          },
        },
      },
      { tool: "fetch", bound: "headered", pageFetcher: createTestPageFetcher() },
    );

    await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider: preparedFetchProvider(prepared),
      interceptors: [],
    });

    expect(transportCalls[0]?.headers["X-Extra"]).toBe("extra");
    expect(transportCalls[0]?.headers["X-Configured"]).toBe("yes");
    // The module's own value wins over the configured one, once.
    expect(transportCalls[0]?.headers["X-Shared"]).toBe("module");
  });

  it("refuses a header it cannot send, before any request", async () => {
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      return [
        {
          ok: true as const,
          url,
          response: await fetchPage(url, { headers: { Host: "elsewhere.test" } }),
        },
      ];
    });

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow('fetchPage: unusable request header "Host"');
    expect(transportCalls).toHaveLength(0);
  });

  it("refuses a non-string header value before any request", async () => {
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      return [
        {
          ok: true as const,
          url,
          response: await fetchPage(url, {
            headers: { "X-Extra": 42 as unknown as string },
          }),
        },
      ];
    });

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow('fetchPage: unusable request header "X-Extra"');
    expect(transportCalls).toHaveLength(0);
  });
});

describe("a module's fetchPage scoping", () => {
  it("keeps the module's own headers on the page it asked for, not on a redirect's target", async () => {
    respondWith(
      new Response(null, { status: 302, headers: { location: "https://elsewhere.test/page" } }),
      new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const url = urls[0]!;
      const response = await fetchPage(url, { headers: { "X-Extra": "extra" } });
      return [{ ok: true as const, url, response }];
    });

    await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider,
      interceptors: [],
    });

    expect(transportCalls[0]?.headers["X-Extra"]).toBe("extra");
    expect(transportCalls[1]?.headers["X-Extra"]).toBeUndefined();
  });

  it("rejects a non-http(s) URL instead of fetching it", async () => {
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const response = await (fetchPage as unknown as (url: string) => Promise<{ text: string }>)(
        "ftp://example.com/file",
      );
      return [{ ok: true as const, url: urls[0]!, response }];
    });

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow("fetchPage requires a valid http:// or https:// URL");
    expect(transportCalls).toHaveLength(0);
  });

  it("rejects a string where options must be an object rather than defaulting the format", async () => {
    const provider = await loadFetchProvider(async (urls, { fetchPage }) => {
      const response = await (
        fetchPage as unknown as (url: string, options: string) => Promise<{ text: string }>
      )(urls[0]!, "raw");
      return [{ ok: true as const, url: urls[0]!, response }];
    });

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow("fetchPage options must be an object when set");
    expect(transportCalls).toHaveLength(0);
  });
});

describe("a fetch context without a page fetcher", () => {
  it("throws the configuration error when the context is built", () => {
    expect(() => createFetchCallContext({ creds: {}, runtime: {}, format: "text" })).toThrow(
      "No page fetcher was supplied for this load",
    );
  });
});
