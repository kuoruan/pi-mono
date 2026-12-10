import { basename, join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadProviderModules, providerModulesDir } from "#src/catalog/custom.ts";
import { BUILTIN_PROVIDERS } from "#src/catalog/registry.ts";
import type {
  CustomFetchContext,
  CustomProvider,
  CustomSearchContext,
  FetchFormat,
} from "#src/catalog/types.ts";
import { defineProvider } from "#src/catalog/types.ts";
import { resolveBaseUrl } from "#src/config/credentials.ts";
import { instantiateProvider } from "#src/config/instantiate.ts";
import { fetchUrlContent } from "#src/fetch/content.ts";

import { resetVolume, writeFile } from "./support/memfs.ts";
import {
  createTestPageFetcher,
  resetTransport,
  respondWith,
  transportCalls,
} from "./support/transport.ts";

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

function searchOnly(
  name: string,
  calls: Array<{ query: string; context: CustomSearchContext }> = [],
): CustomProvider {
  return {
    name,
    label: name,
    search: async (query, context) => {
      calls.push({ query, context });
      return { query, results: [] };
    },
  };
}

beforeEach(() => {
  resetVolume();
  resetTransport();
});

describe("providerModulesDir", () => {
  it("sits beside the config file, outside Pi's extension scan", () => {
    expect(DIR).toMatch(/[\\/]\.pi[\\/]agent[\\/]webbox[\\/]providers$/);
    expect(DIR).not.toContain("extensions");
  });
});

describe("loadProviderModules — scanning", () => {
  it("returns the built-in table untouched when the directory does not exist", () => {
    expect(loadProviderModules({ builtin: BUILTIN_PROVIDERS })).toEqual({
      metas: [...BUILTIN_PROVIDERS],
      diagnostics: [],
    });
  });

  it("imports .ts, .mts, .js and .mjs, and nothing else", () => {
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
    const result = loadProviderModules({
      builtin: [],
      importModule: (path) => {
        imported.push(basename(path));
        return { default: searchOnly(basename(path, basename(path).match(/\.[^.]+$/)?.[0])) };
      },
    });

    expect(imported).toEqual(["a.ts", "b.mts", "c.js", "d.mjs"]);
    expect(result.metas.map((meta) => meta.name)).toEqual(["a", "b", "c", "d"]);
  });

  it("reports an unreadable directory instead of throwing", () => {
    writeFile(join(DIR, "not-a-directory"), "x");
    const result = loadProviderModules({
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
    const calls: Array<{ query: string; context: CustomSearchContext }> = [];
    const result = loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      importModule: importFrom({ "echo.ts": { default: searchOnly("echo", calls) } }),
    });

    expect(result.metas.map((meta) => meta.name)).toEqual([
      ...BUILTIN_PROVIDERS.map((meta) => meta.name),
      "echo",
    ]);

    const meta = result.metas.find((candidate) => candidate.name === "echo");
    const adapter = meta?.create({ apiKey: "secret", baseUrl: "https://echo.test" });
    if (!adapter || !("search" in adapter)) throw new Error("expected a search adapter");
    await adapter.search("pi", { maxResults: 3 });

    expect(calls).toEqual([
      {
        query: "pi",
        context: {
          maxResults: 3,
          signal: undefined,
          creds: { apiKey: "secret", baseUrl: "https://echo.test" },
        },
      },
    ]);
    // A module that declares no connection asks the user for nothing.
    expect(meta?.connection).toBeUndefined();
  });

  it("accepts a fetch-only module and builds a fetch-only adapter", async () => {
    writeModules(["fetch.ts"]);
    const calls: Array<{ url: string; format: FetchFormat; context: CustomFetchContext }> = [];
    const custom: CustomProvider = {
      name: "fetchy",
      label: "Fetchy",
      fetch: async (url, format, context) => {
        calls.push({ url, format, context });
        return { text: "body" };
      },
    };
    const result = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "fetch.ts": { default: custom } }),
    });

    const adapter = result.metas[0]?.create({});
    expect(adapter && "search" in adapter).toBe(false);
    await expect(
      adapter && "fetch" in adapter ? adapter.fetch("https://x.test", "raw", {}) : undefined,
    ).resolves.toEqual({
      text: "body",
    });
    expect(calls[0]).toEqual({
      url: "https://x.test",
      format: "raw",
      context: { signal: undefined, fetchPage: expect.any(Function), creds: {} },
    });
  });

  it("takes a bare module object as the export when there is no default", () => {
    writeModules(["bare.ts"]);
    const result = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "bare.ts": searchOnly("bare") }),
    });
    expect(result.metas.map((meta) => meta.name)).toEqual(["bare"]);
  });
});

describe("loadProviderModules — name collisions", () => {
  it("skips a module that claims a built-in name instead of replacing it", () => {
    // A same-name module would quietly inherit an implementation's credentials
    // and defaults; it is a provider of its own, chosen like any other.
    writeModules(["searxng.ts"]);
    const result = loadProviderModules({
      builtin: BUILTIN_PROVIDERS,
      importModule: importFrom({ "searxng.ts": { default: searchOnly("searxng") } }),
    });

    expect(result.metas).toEqual([...BUILTIN_PROVIDERS]);
    expect(result.diagnostics).toEqual([
      { file: "searxng.ts", reason: 'duplicate provider name "searxng"' },
    ]);
  });

  it("keeps the built-in's declaration untouched by a colliding module", () => {
    writeModules(["brave.ts"]);
    const result = loadProviderModules({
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

describe("loadProviderModules — skips and diagnostics", () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ["not-an-object", "nope", /not an object/],
    ["no-name", { label: "x", search: () => {} }, /name must be a non-empty string/],
    ["no-label", { name: "x", search: () => {} }, /label must be a non-empty string/],
    [
      "no-capability",
      { name: "x", label: "X" },
      /must implement at least one of search, fetch, answer/,
    ],
    ["bad-search", { name: "x", label: "X", search: 1 }, /search must be a function/],
    ["bad-answer", { name: "x", label: "X", answer: 1 }, /answer must be a function/],
    [
      "bad-connection",
      { name: "x", label: "X", connection: 1, search: () => {} },
      /connection must be an object/,
    ],
    [
      "bad-api-key-block",
      { name: "x", label: "X", connection: { apiKey: 1 }, search: () => {} },
      /connection.apiKey must be an object/,
    ],
    [
      "bad-required",
      { name: "x", label: "X", connection: { apiKey: { required: "yes" } }, search: () => {} },
      /connection.apiKey.required must be a boolean/,
    ],
    [
      "bad-env",
      {
        name: "x",
        label: "X",
        connection: { apiKey: { required: true, env: "X" } },
        search: () => {},
      },
      /connection.apiKey.env must be an array of non-empty strings/,
    ],
    [
      "bad-env-entry",
      {
        name: "x",
        label: "X",
        connection: { apiKey: { required: true, env: ["  "] } },
        search: () => {},
      },
      /connection.apiKey.env must be an array of non-empty strings/,
    ],
    [
      "bad-default",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { required: false, default: "" } },
        search: () => {},
      },
      /connection.baseUrl.default must be a non-empty string/,
    ],
    [
      "bad-split-entry",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { fetch: { required: "yes" } } },
        search: () => {},
      },
      /connection.baseUrl.fetch.required must be a boolean/,
    ],
    [
      "bad-split-shape",
      { name: "x", label: "X", connection: { baseUrl: { search: 1 } }, search: () => {} },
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
        search: () => {},
      },
      /connection.baseUrl.required must be a boolean/,
    ],
    [
      "mixed-forms",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { required: true, fetch: { required: true } } },
        search: () => {},
      },
      /connection.baseUrl must not mix a shared declaration with per-capability ones/,
    ],
    [
      "bad-default-scheme",
      {
        name: "x",
        label: "X",
        connection: { baseUrl: { required: false, default: "ftp://x.test" } },
        search: () => {},
      },
      /connection.baseUrl.default must be an http/,
    ],
  ];

  it.each(cases)("skips a module whose export fails validation (%s)", (file, exported, reason) => {
    writeModules([`${file}.ts`]);
    const result = loadProviderModules({
      builtin: [],
      importModule: importFrom({ [`${file}.ts`]: { default: exported } }),
    });
    expect(result.metas).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.file).toBe(`${file}.ts`);
    expect(result.diagnostics[0]?.reason).toMatch(reason);
    // A diagnostic names the field, never the value it rejected.
    expect(result.diagnostics[0]?.reason).not.toContain("ftp://");
  });

  it("contains a throwing property read to its own file", () => {
    // Reading the export is part of the per-file boundary: a getter that throws
    // must not abort the modules after it.
    writeModules(["traps.ts", "good.ts"]);
    const trap = {
      get name(): string {
        throw new Error("getter exploded");
      },
    };
    const result = loadProviderModules({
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
    Object.defineProperty(
      provider,
      "search",
      guarded("search", async () => ({ results: [] })),
    );

    const adapter = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "once.ts": { default: provider } }),
    }).metas[0]?.create({});
    if (!adapter || !("search" in adapter)) throw new Error("expected a search adapter");

    await expect(adapter.search("q", { maxResults: 1 })).resolves.toEqual({ results: [] });
    expect([...reads.values()]).toEqual([1]);
  });

  it("never repeats another module's error text", () => {
    // The message is another module's; it can carry a URL or a token.
    writeModules(["noisy.ts"]);
    const secret = "sk-live-5142";
    const result = loadProviderModules({
      builtin: [],
      importModule: () => {
        throw new Error(`request to https://x.test/?key=${secret} failed`);
      },
    });

    expect(result.diagnostics[0]?.reason).toBe("import failed");
  });

  it("rejects an ES module that only has named exports", () => {
    // Named exports are not a provider, and a module that forgets `default`
    // must be reported rather than half-accepted.
    writeModules(["named.ts"]);
    const result = loadProviderModules({
      builtin: [],
      importModule: () => ({
        __esModule: true,
        name: "named",
        label: "Named",
        search: () => ({ results: [] }),
      }),
    });

    expect(result.metas).toEqual([]);
    expect(result.diagnostics).toEqual([{ file: "named.ts", reason: "import failed" }]);
  });

  it("hands a module the documented credential shape, not the built-in empty string", async () => {
    writeModules(["nokey.ts"]);
    const calls: Array<{ query: string; context: CustomSearchContext }> = [];
    const adapter = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "nokey.ts": { default: searchOnly("nokey", calls) } }),
    }).metas[0]?.create({ apiKey: "" });
    if (!adapter || !("search" in adapter)) throw new Error("expected a search adapter");
    await adapter.search("q", { maxResults: 1 });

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
      async search() {
        return { results: [{ title: this.marker, url: "https://x.test", snippet: "" }] };
      },
    };
    const adapter = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "receiver.ts": { default: provider } }),
    }).metas[0]?.create({});
    if (!adapter || !("search" in adapter)) throw new Error("expected a search adapter");

    expect((await adapter.search("q", { maxResults: 1 })).results[0]?.title).toBe("mine");
  });

  it("keeps a class instance's prototype methods and private fields", async () => {
    writeModules(["cls.ts"]);
    class ClassProvider {
      readonly name = "cls";
      readonly label = "Cls";
      readonly #prefix = "kept";
      async search(query: string) {
        const title = `${this.#prefix}:${query}`;
        return { results: [{ title, url: "https://x.test", snippet: "" }] };
      }
    }
    const adapter = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "cls.ts": { default: new ClassProvider() } }),
    }).metas[0]?.create({});
    if (!adapter || !("search" in adapter)) throw new Error("expected a search adapter");

    expect((await adapter.search("q", { maxResults: 1 })).results[0]?.title).toBe("kept:q");
  });

  it("trims a padded module name where the name is used, not in the module", async () => {
    writeModules(["pad.ts"]);
    const provider = { ...searchOnly("pad"), name: " pad ", label: " Padded " };
    const result = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "pad.ts": { default: provider } }),
    });

    expect(result.metas.map((meta) => meta.name)).toEqual(["pad"]);
    expect(result.metas[0]?.label).toBe("Padded");
    expect(provider.name).toBe(" pad ");
  });

  it("records an import failure and keeps loading the next file", () => {
    writeModules(["broken.ts", "good.ts"]);
    const result = loadProviderModules({
      builtin: [],
      importModule: (path) => {
        if (basename(path) === "broken.ts") throw new Error("boom");
        return { default: searchOnly("good") };
      },
    });

    expect(result.metas.map((meta) => meta.name)).toEqual(["good"]);
    expect(result.diagnostics).toEqual([{ file: "broken.ts", reason: "import failed" }]);
  });

  it("keeps the first module when two declare the same name", () => {
    writeModules(["a.ts", "b.ts"]);
    const result = loadProviderModules({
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
  it("returns the merged catalog and the diagnostics for what it skipped", () => {
    writeModules(["good.ts", "bad.ts", "brave.ts"]);
    const catalog = loadProviderModules({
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

  it("builds a fresh catalog per call instead of installing one", () => {
    // Two loads in one process must not read each other's providers.
    writeModules(["one.ts"]);
    const first = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "one.ts": { default: searchOnly("one") } }),
    });
    const second = loadProviderModules({
      builtin: [],
      importModule: importFrom({ "one.ts": { default: searchOnly("two") } }),
    });

    expect(first.metas.map((meta) => meta.name)).toEqual(["one"]);
    expect(second.metas.map((meta) => meta.name)).toEqual(["two"]);
  });
});

describe("CustomProvider — capability types", () => {
  it("requires at least one capability and keeps the declared one", async () => {
    // @ts-expect-error — a module with neither capability is not a provider.
    ({ name: "x", label: "X" }) satisfies CustomProvider;
    const search = defineProvider({
      name: "x",
      label: "X",
      search: async (query: string, _context: CustomSearchContext) => ({ query, results: [] }),
    });
    const both: CustomProvider = {
      name: "y",
      label: "Y",
      search: async () => ({ query: "", results: [] }),
      fetch: async () => ({ text: "" }),
    };

    const answering: CustomProvider = {
      name: "z",
      label: "Z",
      answer: async () => ({ answer: "", citations: [] }),
      search: async () => ({ query: "", results: [] }),
    };

    expect(answering.name).toBe("z");
    expect(both.name).toBe("y");
    expect(await search.search("q", { maxResults: 1, creds: {} })).toEqual({
      query: "q",
      results: [],
    });
  });
});

/**
 * Loads one module through the injected importer.
 *
 * @param exported - The module's default export.
 * @returns The catalog the loader produced.
 */
function loadAnswerModule(exported: unknown) {
  writeModules(["answering.ts"]);
  return loadProviderModules({
    builtin: [],
    importModule: importFrom({ "answering.ts": { default: exported } }),
  });
}

describe("a module that answers", () => {
  it("declares the answer capability and nothing else", () => {
    const catalog = loadAnswerModule({
      name: "answering",
      label: "Answering",
      answer: async () => ({ answer: "a", citations: [] }),
    });
    expect(catalog.metas[0]?.capabilities).toEqual({
      search: false,
      fetch: false,
      answer: true,
    });
  });

  it("builds an adapter with answer only, so no other tool can pick it", () => {
    const adapter = loadAnswerModule({
      name: "answering",
      label: "Answering",
      answer: async () => ({ answer: "a", citations: [] }),
    }).metas[0]?.create({});
    expect(adapter && "search" in adapter).toBe(false);
    expect(adapter && "fetch" in adapter).toBe(false);
    expect(adapter && "answer" in adapter).toBe(true);
  });

  it("carries search and answer together", async () => {
    const catalog = loadAnswerModule({
      name: "answering",
      label: "Answering",
      search: async (query: string) => ({ query, results: [] }),
      answer: async () => ({ answer: "a", citations: [] }),
    });
    expect(catalog.metas[0]?.capabilities).toEqual({
      search: true,
      fetch: false,
      answer: true,
    });
  });

  it("hands the module this call's credentials", async () => {
    const seen: unknown[] = [];
    const adapter = loadAnswerModule({
      name: "answering",
      label: "Answering",
      connection: { apiKey: { required: true, env: ["ANSWERING_KEY"] } },
      answer: async (query: string, context: { creds: unknown }) => {
        seen.push({ query, creds: context.creds });
        return { answer: query, citations: [] };
      },
    }).metas[0]?.create({ apiKey: "secret" });
    if (!adapter || !("answer" in adapter)) throw new Error("expected an answer adapter");

    await adapter.answer("q", {});
    expect(seen).toEqual([{ query: "q", creds: { apiKey: "secret", baseUrl: undefined } }]);
  });

  it("rejects an answer the tool cannot render", async () => {
    const adapter = loadAnswerModule({
      name: "answering",
      label: "Answering",
      answer: async () => ({ answer: "a", citations: "x" }),
    }).metas[0]?.create({});
    if (!adapter || !("answer" in adapter)) throw new Error("expected an answer adapter");

    await expect(adapter.answer("q", {})).rejects.toThrow(
      'Provider "answering" returned an invalid answer response (citations is not an array)',
    );
  });

  it("names the citation field that is wrong", async () => {
    const adapter = loadAnswerModule({
      name: "answering",
      label: "Answering",
      answer: async () => ({ answer: "a", citations: [{ title: "t" }] }),
    }).metas[0]?.create({});
    if (!adapter || !("answer" in adapter)) throw new Error("expected an answer adapter");

    await expect(adapter.answer("q", {})).rejects.toThrow(
      'Provider "answering" returned an invalid answer response (citations[0].url is not a string)',
    );
  });
});

/**
 * Runs a `search` that returns `response` through the adapter the tools see.
 *
 * @param response - The value the module's `search` resolves with.
 * @returns The adapter's `search` promise.
 */
async function searchWith(response: unknown) {
  writeModules(["shape.ts"]);
  const adapter = loadProviderModules({
    builtin: [],
    importModule: importFrom({
      "shape.ts": {
        default: {
          name: "shape",
          label: "Shape",
          search: async () => response,
        },
      },
    }),
  }).metas[0]?.create({});
  if (!adapter || !("search" in adapter)) throw new Error("expected a search adapter");
  return adapter.search("q", { maxResults: 1 });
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
    const adapter = loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "body.ts": {
          default: { name: "body", label: "Body", fetch: async () => ({ title: "t" }) },
        },
      }),
    }).metas[0]?.create({});
    if (!adapter || !("fetch" in adapter)) throw new Error("expected a fetch adapter");

    await expect(adapter.fetch("https://x.test", "text", {})).rejects.toThrow(
      'Provider "body" returned an invalid fetch response (text is not a string)',
    );
  });
});

// The pipeline, not just the adapter: a module whose `fetch` misbehaves must
// not cause a second request against the target URL.
/**
 * Loads one module and returns the fetch-capable adapter the tool would use.
 *
 * @param fetchImpl - The module's `fetch`, as the author would write it.
 * @returns The adapter the pipeline calls.
 */
function loadFetchProvider(
  fetchImpl: (url: string, format: FetchFormat, context: CustomFetchContext) => Promise<unknown>,
) {
  writeModules(["fetching.ts"]);
  const adapter = loadProviderModules({
    builtin: [],
    importModule: importFrom({
      "fetching.ts": { default: { name: "fetching", label: "Fetching", fetch: fetchImpl } },
    }),
  }).metas[0]?.create({}, { pageFetcher: createTestPageFetcher() });
  if (!adapter || !("fetch" in adapter)) throw new Error("expected a fetch adapter");
  return adapter;
}

describe("a user provider that declares one base URL per capability", () => {
  it("loads the split declaration and resolves each half only for its tool", () => {
    writeModules(["split.ts"]);
    const catalog = loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "split.ts": {
          default: {
            name: "split",
            label: "Split",
            connection: { baseUrl: { fetch: { required: true, env: ["SPLIT_READER_URL"] } } },
            search: async () => ({ results: [] }),
            fetch: async () => ({ text: "" }),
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
      resolveBaseUrl(catalog, "split", { baseUrls: { split: "http://cfg.test" } }, "search"),
    ).toEqual({
      source: "unset",
    });
    expect(resolveBaseUrl(catalog, "split", {}, "fetch")).toEqual({
      value: "http://split.test:3000",
      source: "env",
      envVar: "SPLIT_READER_URL",
    });
    delete process.env.SPLIT_READER_URL;
  });
});

describe("a user provider with an unusable base URL", () => {
  it("is never called, and the reason keeps the tier that supplied it", () => {
    writeModules(["opt.ts"]);
    const calls = vi.fn<() => Promise<unknown>>(async () => ({ text: "never" }));
    const catalog = loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "opt.ts": {
          default: {
            name: "opt",
            label: "Opt",
            connection: { baseUrl: { required: false, env: ["OPT_URL"] } },
            fetch: calls,
          },
        },
      }),
    });

    expect(() =>
      instantiateProvider(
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
      resolveBaseUrl(catalog, "opt", { baseUrls: { opt: "ftp://opt.test" } }, "search"),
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
    // addition, and it can only fetch this call's URL.
    let seen: { url?: string; format?: FetchFormat; contextKeys?: string[] } = {};
    const provider = loadFetchProvider((url, format, context) => {
      seen = { url, format, contextKeys: Object.keys(context).toSorted() };
      return Promise.resolve({ text: "" });
    });

    await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider,
      interceptors: [],
    });

    expect(seen.url).toBe("https://example.com/page");
    expect(seen.format).toBe("text");
    expect(seen.contextKeys).toEqual(["creds", "fetchPage", "signal"]);
  });

  it("gives search no page delegation — it has no page", async () => {
    const calls: Array<{ query: string; context: CustomSearchContext }> = [];
    writeModules(["searching.ts"]);
    const catalog = loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "searching.ts": { default: searchOnly("searching", calls) },
      }),
    });
    const { provider } = instantiateProvider(catalog, {}, { tool: "search", bound: "searching" });
    await provider.search("q", { maxResults: 3 });

    // The query is positional; the context carries only the parameters this
    // call actually had — with no cancellation requested, there is no signal.
    expect(calls[0]).toEqual({
      query: "q",
      context: { maxResults: 3, creds: { apiKey: undefined, baseUrl: undefined } },
    });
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
    const provider = loadFetchProvider((_url, _format, { fetchPage }) => fetchPage());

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
    const provider = loadFetchProvider((url, format, { fetchPage, signal }) => {
      // The module's call carries its own facts...
      seen();
      expect(url).toBe("https://example.com/page?a=1");
      expect(format).toBe("text");
      expect(signal).toBe(controller.signal);
      // ...and the delegation may override the request.
      return fetchPage({ format: "raw" });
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
    const provider = loadFetchProvider((_url, _format, { fetchPage }) => fetchPage());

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
    const provider = loadFetchProvider((_url, _format, { fetchPage }) =>
      fetchPage({ format: "markdown" }),
    );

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
    const provider = loadFetchProvider((_url, _format, { fetchPage }) => fetchPage());

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow(/503/);

    expect(transportCalls).toHaveLength(1);
  });

  it("is not retried by the host after the module rejects", async () => {
    const calls = vi.fn<() => Promise<unknown>>(async () => {
      throw new Error("module says no");
    });
    const provider = loadFetchProvider(calls);

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow("module says no");

    expect(calls).toHaveBeenCalledTimes(1);
    expect(transportCalls).toHaveLength(0);
  });
});

describe("a user provider inside fetchUrlContent", () => {
  it("reports a response without text, once, with no fallback request", async () => {
    const calls = vi.fn<() => Promise<unknown>>(async () => ({ title: "no body" }));
    const provider = loadFetchProvider(calls);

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
      (url: string, format: FetchFormat, context: CustomFetchContext) => Promise<unknown>
    >(
      (_url, _format, { signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError")),
          );
        }),
    );
    const provider = loadFetchProvider(calls);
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
    const seen: Array<CustomFetchContext["creds"]> = [];
    const catalog = loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "scoped.ts": {
          default: {
            name: "scoped",
            label: "Scoped",
            fetch: async (_url: string, _format: FetchFormat, context: CustomFetchContext) => {
              seen.push(context.creds);
              return context.fetchPage();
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
    const { provider } = instantiateProvider(catalog, config, {
      tool: "fetch",
      bound: "scoped",
      pageFetcher: createTestPageFetcher(),
    });

    await provider.fetch("https://example.com/page", "text", {});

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
    const provider = loadFetchProvider((_url, _format, { fetchPage }) =>
      fetchPage({ url: "https://other.test/elsewhere" }),
    );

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
    const catalog = loadProviderModules({
      builtin: [],
      importModule: importFrom({
        "headered.ts": {
          default: {
            name: "headered",
            label: "Headered",
            fetch: (_url: string, _format: FetchFormat, { fetchPage }: CustomFetchContext) =>
              fetchPage({ headers: { "X-Extra": "extra", "X-Shared": "module" } }),
          },
        },
      }),
    });
    const { provider } = instantiateProvider(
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
      provider,
      interceptors: [],
    });

    expect(transportCalls[0]?.headers["X-Extra"]).toBe("extra");
    expect(transportCalls[0]?.headers["X-Configured"]).toBe("yes");
    // The module's own value wins over the configured one, once.
    expect(transportCalls[0]?.headers["X-Shared"]).toBe("module");
  });

  it("refuses a header it cannot send, before any request", async () => {
    const provider = loadFetchProvider((_url, _format, { fetchPage }) =>
      fetchPage({ headers: { Host: "elsewhere.test" } }),
    );

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow('fetchPage: unusable request header "Host"');
    expect(transportCalls).toHaveLength(0);
  });
});

describe("a module's fetchPage scoping", () => {
  it("keeps the module's own headers on the page it asked for, not on a redirect's target", async () => {
    respondWith(
      new Response(null, { status: 302, headers: { location: "https://elsewhere.test/page" } }),
      new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const provider = loadFetchProvider((_url, _format, { fetchPage }) =>
      fetchPage({ url: "https://example.com/page", headers: { "X-Extra": "extra" } }),
    );

    await fetchUrlContent("https://example.com/page", {
      format: "text",
      provider,
      interceptors: [],
    });

    expect(transportCalls[0]?.headers["X-Extra"]).toBe("extra");
    expect(transportCalls[1]?.headers["X-Extra"]).toBeUndefined();
  });

  it("rejects the old string argument rather than silently losing the format", async () => {
    const provider = loadFetchProvider((_url, _format, { fetchPage }) =>
      (fetchPage as unknown as (legacy: string) => Promise<unknown>)("raw"),
    );

    await expect(
      fetchUrlContent("https://example.com/page", { format: "text", provider, interceptors: [] }),
    ).rejects.toThrow("fetchPage takes an options object, not a format string");
    expect(transportCalls).toHaveLength(0);
  });
});
