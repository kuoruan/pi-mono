/**
 * User-authored providers: the modules under `<agent-dir>/webbox/providers/`.
 *
 * Loaded once, at extension load, and appended to the built-in table — the
 * result is the catalog that load hands to every reader. A module that cannot
 * be loaded is skipped and recorded, never fatal: the built-ins must survive a
 * broken file, the same posture the config file gets.
 *
 * A module never replaces a built-in by reusing its name. It is a provider of
 * its own, chosen in a slot like any other, because a same-name module would
 * silently inherit credentials and defaults declared by an implementation it
 * knows nothing about.
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";

import { createJiti } from "jiti";

import { getExtensionDir } from "#src/config/config.ts";
import { PROVIDER_TOOLS } from "#src/constants.ts";
import { isHttpUrl } from "#src/support/url.ts";

import {
  providerMetaFor,
  type LoadedProvider,
  type ModuleAnswer,
  type ModuleFetch,
  type ModuleSearch,
} from "./custom/adapt.ts";
import type {
  BaseUrlDeclaration,
  BaseUrlsByCapability,
  ProviderCatalog,
  ProviderConnection,
  ProviderDiagnostic,
  ProviderMeta,
  SearchFeatures,
} from "./types.ts";

const PROVIDERS_DIR_NAME = "providers";
const MODULE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs"] as const;

export interface ProviderModuleLoadOptions {
  dir?: string;
  importModule?: (path: string) => unknown;
  builtin?: readonly ProviderMeta[];
}

/**
 * Where provider modules live: `<agent-dir>/webbox/providers/`.
 *
 * @returns The absolute directory path.
 */
export function providerModulesDir(): string {
  return join(getExtensionDir(), PROVIDERS_DIR_NAME);
}

/**
 * Whether a directory entry is a provider module this loader will import.
 *
 * @param name - The entry's file name.
 * @returns True for `.ts`/`.mts`/`.js`/`.mjs`, ignoring declarations, dotfiles and `_`-prefixed
 *   files.
 */
function isProviderModule(name: string): boolean {
  if (name.startsWith(".") || name.startsWith("_")) return false;
  if (name.endsWith(".d.ts")) return false;
  return MODULE_EXTENSIONS.some((extension) => name.endsWith(extension));
}

/**
 * The module file names in `dir`, in filename order, so load order is stable
 * and a duplicate name resolves to the same file on every run.
 *
 * @param dir - The providers directory.
 * @returns The file names to import, sorted.
 */
function listProviderModules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && isProviderModule(entry.name))
    .map((entry) => entry.name)
    .toSorted();
}

/**
 * The default importer: `jiti` in synchronous mode, TypeScript included, with
 * the module cache off so an edited provider is re-read on the next load.
 *
 * @returns A function that imports one module path.
 */
function createModuleImporter(): (path: string) => unknown {
  const jiti = createJiti(import.meta.url, { moduleCache: false, interopDefault: false });
  return (path) => jiti(path);
}

// A field read that either yields a value or the reason it cannot be used.
type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

/**
 * Reads an optional string field exactly once.
 *
 * @param field - The declared field name, for the diagnostic.
 * @param value - The value as read from the module.
 * @returns The string (absent when unset), or the reason it is not usable.
 */
function readStringField(field: string, value: unknown): Read<string | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, reason: `${field} must be a non-empty string when set` };
  }
  return { ok: true, value };
}

/**
 * Reads a declaration's environment-variable list exactly once.
 *
 * @param field - The declared field name, for the diagnostic.
 * @param value - The value as read from the module.
 * @returns The list (empty when unset), or the reason it is not usable.
 */
function readEnvList(field: string, value: unknown): Read<readonly string[]> {
  if (value === undefined) return { ok: true, value: [] };
  const valid =
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry.trim() !== "");
  if (!valid)
    return { ok: false, reason: `${field} must be an array of non-empty strings when set` };
  return { ok: true, value: value as string[] };
}

/**
 * Reads one base-URL declaration: the object shared by every capability, or
 * one capability of a split declaration.
 *
 * @param path - Where the block sits, for the diagnostic.
 * @param block - The declaration as read from the module.
 * @returns The declaration, or the reason it is not usable.
 */
function readBaseUrlDeclaration(
  path: string,
  block: Record<string, unknown>,
): Read<BaseUrlDeclaration> {
  if (typeof block.required !== "boolean") {
    return { ok: false, reason: `${path}.required must be a boolean` };
  }
  const env = readEnvList(`${path}.env`, block.env);
  if (!env.ok) return env;
  const fallback = readStringField(`${path}.default`, block.default);
  if (!fallback.ok) return fallback;
  if (fallback.value !== undefined && !isHttpUrl(fallback.value)) {
    return { ok: false, reason: `${path}.default must be an http:// or https:// URL` };
  }
  return {
    ok: true,
    value: {
      required: block.required,
      env: env.value,
      ...(fallback.value === undefined ? {} : { default: fallback.value }),
    },
  };
}

/**
 * Reads a module's `connection` declaration exactly once.
 *
 * @param value - The value as read from the module.
 * @returns The declaration (absent when unset), or the reason it is not usable.
 */
function readConnection(value: unknown): Read<ProviderConnection | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, reason: "connection must be an object when set" };
  }
  const declared = value as Record<string, unknown>;
  const connection: ProviderConnection = {};

  const apiKey = declared.apiKey;
  if (apiKey !== undefined) {
    if (typeof apiKey !== "object" || apiKey === null || Array.isArray(apiKey)) {
      return { ok: false, reason: "connection.apiKey must be an object when set" };
    }
    const block = apiKey as Record<string, unknown>;
    if (typeof block.required !== "boolean") {
      return { ok: false, reason: "connection.apiKey.required must be a boolean" };
    }
    const env = readEnvList("connection.apiKey.env", block.env);
    if (!env.ok) return env;
    connection.apiKey = { required: block.required, env: env.value };
  }

  const baseUrl = declared.baseUrl;
  if (baseUrl !== undefined) {
    if (typeof baseUrl !== "object" || baseUrl === null || Array.isArray(baseUrl)) {
      return { ok: false, reason: "connection.baseUrl must be an object when set" };
    }
    const spec = baseUrl as Record<string, unknown>;
    // The capability keys tell the shared and per-capability forms apart: one
    // declaration covering every capability, or one per capability. Keying on them rather than on
    // `required` keeps a missing `required` reported as exactly that.
    const perCapability = PROVIDER_TOOLS.flatMap((tool) => {
      // Read once: a module object may define a getter, and validating one value
      // while reading another is how a declaration ends up split.
      const entry = spec[tool];
      return entry === undefined ? [] : [{ tool, entry }];
    });
    if (perCapability.length === 0) {
      const single = readBaseUrlDeclaration("connection.baseUrl", spec);
      if (!single.ok) return single;
      connection.baseUrl = single.value;
    } else {
      if ("required" in spec) {
        return {
          ok: false,
          reason: "connection.baseUrl must not mix a shared declaration with per-capability ones",
        };
      }
      const split: BaseUrlsByCapability = {};
      for (const { tool, entry } of perCapability) {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          return { ok: false, reason: `connection.baseUrl.${tool} must be an object when set` };
        }
        const read = readBaseUrlDeclaration(
          `connection.baseUrl.${tool}`,
          entry as Record<string, unknown>,
        );
        if (!read.ok) return read;
        split[tool] = read.value;
      }
      connection.baseUrl = split;
    }
  }

  return { ok: true, value: connection };
}

/**
 * Reads a module's optional search feature declaration.
 *
 * @param value - The value as read from the module.
 * @returns The features (absent when unset), or the reason they are not usable.
 */
function readSearchFeatures(value: unknown): Read<SearchFeatures | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, reason: "searchFeatures must be an object when set" };
  }
  const declared = value as Record<string, unknown>;
  const features: SearchFeatures = {};
  for (const field of ["recency", "includeDomains", "excludeDomains"] as const) {
    const entry = declared[field];
    if (entry === undefined) continue;
    if (typeof entry !== "boolean") {
      return { ok: false, reason: `searchFeatures.${field} must be a boolean when set` };
    }
    features[field] = entry;
  }
  return { ok: true, value: features };
}

/**
 * Reads one module's export once, checks it against the contract, and snapshots
 * what the rest of the loader needs. The callbacks are bound to the exported
 * object here, so it keeps its prototype and private fields and is never read
 * again after this point.
 *
 * @param value - The module's default export (or the module object itself).
 * @returns The snapshot, or a one-line reason the export is not a provider.
 */
function validateProviderModule(value: unknown): LoadedProvider | string {
  if (typeof value !== "object" || value === null) return "default export is not an object";
  const candidate = value as Record<string, unknown>;

  const name = candidate.name;
  if (typeof name !== "string" || name.trim() === "") return "name must be a non-empty string";
  const label = candidate.label;
  if (typeof label !== "string" || label.trim() === "") return "label must be a non-empty string";

  const declaredConnection = readConnection(candidate.connection);
  if (!declaredConnection.ok) return declaredConnection.reason;
  const connection = declaredConnection.value;

  const declaredFeatures = readSearchFeatures(candidate.searchFeatures);
  if (!declaredFeatures.ok) return declaredFeatures.reason;
  const searchFeatures = declaredFeatures.value;

  const searchEntry = candidate.search;
  if (searchEntry !== undefined && typeof searchEntry !== "function") {
    return "search must be a function when set";
  }
  const fetchEntry = candidate.fetch;
  if (fetchEntry !== undefined && typeof fetchEntry !== "function") {
    return "fetch must be a function when set";
  }
  const answerEntry = candidate.answer;
  if (answerEntry !== undefined && typeof answerEntry !== "function") {
    return "answer must be a function when set";
  }
  if (searchEntry === undefined && fetchEntry === undefined && answerEntry === undefined) {
    return "a provider must implement at least one of search, fetch, answer";
  }

  return {
    name: name.trim(),
    label: label.trim(),
    ...(connection ? { connection } : {}),
    ...(searchFeatures ? { searchFeatures } : {}),
    ...(searchEntry !== undefined ? { search: (searchEntry as ModuleSearch).bind(value) } : {}),
    ...(fetchEntry !== undefined ? { fetch: (fetchEntry as ModuleFetch).bind(value) } : {}),
    ...(answerEntry !== undefined ? { answer: (answerEntry as ModuleAnswer).bind(value) } : {}),
  };
}

/**
 * Imports every module in `dir` and merges the ones that pass validation.
 *
 * @param options - Overrides for the directory, importer and built-in table.
 * @returns The merged catalog and the diagnostics for skipped modules.
 */

export function loadProviderModules(options: ProviderModuleLoadOptions = {}): ProviderCatalog {
  const {
    dir = providerModulesDir(),
    importModule = createModuleImporter(),
    builtin = [],
  } = options;
  const diagnostics: ProviderDiagnostic[] = [];

  let files: string[];
  try {
    files = listProviderModules(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // Same rule as a failed import: the reason is fixed, not the errno text.
      diagnostics.push({ file: dir, reason: "cannot read directory" });
    }
    return { metas: [...builtin], diagnostics };
  }

  const accepted: LoadedProvider[] = [];
  // Built-in names are taken: a module may not shadow one.
  const seen = new Set(builtin.map((meta) => meta.name));
  for (const file of files) {
    // One boundary per file: importing, reading the export and validating it can
    // all throw (a module may export a throwing getter), and none of them may
    // stop the next file from loading. The reason is fixed — another module's
    // error text can carry a URL or a token, and this string is printed.
    let validated: LoadedProvider | string;
    try {
      validated = validateProviderModule(defaultExport(importModule(join(dir, file))));
    } catch {
      diagnostics.push({ file, reason: "import failed" });
      continue;
    }

    if (typeof validated === "string") {
      diagnostics.push({ file, reason: validated });
      continue;
    }
    if (seen.has(validated.name)) {
      diagnostics.push({ file, reason: `duplicate provider name "${validated.name}"` });
      continue;
    }
    seen.add(validated.name);
    accepted.push(validated);
  }

  return { metas: [...builtin, ...accepted.map(providerMetaFor)], diagnostics };
}

/**
 * Reads a module's provider value from what the importer returned.
 *
 * @param exported - The module namespace, or a CommonJS `module.exports`.
 * @returns The default export, or the CommonJS module value.
 * @throws TypeError for an ES module that has no default export.
 */
function defaultExport(exported: unknown): unknown {
  const namespace = exported as Record<string, unknown> | null;
  if (namespace && "default" in namespace) return namespace.default;
  // No default export: a CommonJS `module.exports` is the module's value, while
  // an ES module's named exports are not a provider. jiti marks a transpiled ES
  // module with `__esModule`; a native module namespace carries the tag instead.
  const isNamespace =
    namespace !== null &&
    typeof namespace === "object" &&
    (namespace["__esModule"] === true ||
      (namespace as Record<PropertyKey, unknown>)[Symbol.toStringTag] === "Module");
  if (isNamespace) {
    throw new TypeError("the module has no default export");
  }
  return exported;
}
