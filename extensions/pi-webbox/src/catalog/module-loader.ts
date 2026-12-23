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
import { isNullOrUndef } from "#src/support/values.ts";

import { readProviderModule } from "./module-contract.ts";
import type { ProviderCatalog, ProviderDefinition, ProviderDiagnostic } from "./types.ts";

const PROVIDERS_DIR_NAME = "providers";
const MODULE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs"] as const;

export interface ProviderModuleLoadOptions {
  dir?: string;
  importModule?: (path: string) => unknown | Promise<unknown>;
  builtin?: readonly ProviderDefinition[];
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
 * @param name - The entry file name.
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

let sharedJiti: ReturnType<typeof createJiti> | undefined;

/**
 * The default importer: `jiti.import` loads TypeScript and ESM, with the
 * module cache off so an edited provider is re-read on the next load. One jiti
 * instance is reused across loads.
 *
 * @param path - The module file to import.
 * @returns The module's exports.
 */
function importProviderModule(path: string): Promise<unknown> {
  const jiti = (sharedJiti ??= createJiti(import.meta.url, {
    moduleCache: false,
    interopDefault: false,
  }));
  return jiti.import(path);
}

/**
 * Imports every module in `dir` and merges the ones that pass validation.
 *
 * @param options - Overrides for the directory, importer and built-in table.
 * @returns The merged catalog and the diagnostics for skipped modules.
 */
export async function loadProviderModules(
  options: ProviderModuleLoadOptions = {},
): Promise<ProviderCatalog> {
  const { dir = providerModulesDir(), importModule = importProviderModule, builtin = [] } = options;
  const diagnostics: ProviderDiagnostic[] = [];

  let files: string[];
  try {
    files = listProviderModules(dir);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOENT") {
      diagnostics.push({ file: dir, reason: "cannot read directory" });
    }
    return { metas: [...builtin], diagnostics };
  }

  const accepted: ProviderDefinition[] = [];
  const seen = new Set(builtin.map((meta) => meta.name));
  for (const file of files) {
    let read: ReturnType<typeof readProviderModule>;
    try {
      read = readProviderModule(defaultExport(await importModule(join(dir, file))));
    } catch {
      diagnostics.push({ file, reason: "import failed" });
      continue;
    }

    if (!read.ok) {
      diagnostics.push({ file, reason: read.reason });
      continue;
    }
    const provider = read.value;
    if (seen.has(provider.name)) {
      diagnostics.push({ file, reason: `duplicate provider name "${provider.name}"` });
      continue;
    }
    seen.add(provider.name);
    accepted.push(provider);
  }

  return { metas: [...builtin, ...accepted], diagnostics };
}

/**
 * Reads a module's provider value from what the importer returned.
 *
 * @param exported - The module namespace, or a CommonJS `module.exports`.
 * @returns The default export, or the CommonJS module value.
 * @throws TypeError for an ES module that has no default export.
 */
function defaultExport(exported: unknown): unknown {
  if (isNullOrUndef(exported) || (typeof exported !== "object" && typeof exported !== "function")) {
    return exported;
  }
  if ("default" in exported) return exported.default;
  const isNamespace =
    typeof exported === "object" &&
    (("__esModule" in exported && exported["__esModule"] === true) ||
      (Symbol.toStringTag in exported && exported[Symbol.toStringTag] === "Module"));
  if (isNamespace) {
    throw new TypeError("the module has no default export");
  }
  return exported;
}
