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
import { systemPageFetcher } from "#src/fetch/page.ts";
import { isHttpUrl } from "#src/support/base-url.ts";
import {
  targetHeadersFor,
  isValidHeader,
  mergeHeaders,
  originOfUrl,
} from "#src/support/headers.ts";

import type {
  BaseUrlDeclaration,
  BaseUrlsByCapability,
  CustomFetchContext,
  CustomSearchContext,
  FetchContext,
  FetchFormat,
  FetchPageOptions,
  FetchResponse,
  PageFetcher,
  ProviderHeaders,
  ProviderAdapter,
  ProviderCatalog,
  ProviderConnection,
  ProviderCredentials,
  ProviderDiagnostic,
  ProviderMeta,
  SearchContext,
  SearchResponse,
} from "./types.ts";

const PROVIDERS_DIR_NAME = "providers";
const MODULE_EXTENSIONS = [".ts", ".mts", ".js"] as const;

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
 * @returns True for `.ts`/`.mts`/`.js`, ignoring declarations, dotfiles and `_`-prefixed files.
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

// The one read of a module's export, taken while the per-file error boundary is
// still open. Deduplication, the catalog and every adapter build work from this
// snapshot, so a getter that throws on a second read cannot fail assembly.
type ModuleSearch = (query: string, context: CustomSearchContext) => Promise<SearchResponse>;
type ModuleFetch = (
  url: string,
  format: FetchFormat,
  context: CustomFetchContext,
) => Promise<FetchResponse>;

// Which capabilities a snapshot has, as a union rather than two optional
// fields: "a module implements at least one" is then a fact the type carries,
// and building the adapter needs no unreachable fallback.
type LoadedCapabilities =
  | { kind: "search"; search: ModuleSearch }
  | { kind: "fetch"; fetch: ModuleFetch }
  | { kind: "both"; search: ModuleSearch; fetch: ModuleFetch };

type LoadedProvider = {
  name: string;
  label: string;
  connection?: ProviderConnection;
} & LoadedCapabilities;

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
 * Reads one base-URL declaration: the object shared by both tools, or one
 * capability of a split declaration.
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
    // The capability keys tell the two forms apart: one declaration covering
    // both tools, or one per capability. Keying on them rather than on
    // `required` keeps a missing `required` reported as exactly that.
    const perCapability = PROVIDER_TOOLS.flatMap((tool) => {
      // Read once: a module object may define a getter, and validating one value
      // while reading another is how a declaration becomes two.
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

  const searchEntry = candidate.search;
  if (searchEntry !== undefined && typeof searchEntry !== "function") {
    return "search must be a function when set";
  }
  const fetchEntry = candidate.fetch;
  if (fetchEntry !== undefined && typeof fetchEntry !== "function") {
    return "fetch must be a function when set";
  }
  if (searchEntry === undefined && fetchEntry === undefined) {
    return "a provider must implement search, fetch, or both";
  }

  const meta = {
    name: name.trim(),
    label: label.trim(),
    ...(connection ? { connection } : {}),
  };
  if (searchEntry !== undefined && fetchEntry !== undefined) {
    return {
      ...meta,
      kind: "both",
      search: (searchEntry as ModuleSearch).bind(value),
      fetch: (fetchEntry as ModuleFetch).bind(value),
    };
  }
  if (searchEntry !== undefined) {
    return { ...meta, kind: "search", search: (searchEntry as ModuleSearch).bind(value) };
  }
  return { ...meta, kind: "fetch", fetch: (fetchEntry as ModuleFetch).bind(value) };
}

/**
 * The catalog entry for one module: its snapshot's metadata, and a `create`
 * that hands each call this module's capabilities with the resolved credentials.
 *
 * @param custom - The module's snapshot.
 * @returns The catalog entry.
 */
function providerMetaFor(custom: LoadedProvider): ProviderMeta {
  return {
    name: custom.name,
    label: custom.label,
    // Read from the snapshot, not from a built adapter: choosing a provider must
    // not depend on credentials resolving. `kind` names what is there, so each
    // flag is "everything except the other capability".
    capabilities: { search: custom.kind !== "fetch", fetch: custom.kind !== "search" },
    ...(custom.connection ? { connection: custom.connection } : {}),
    create: (creds, runtime) => adaptProvider(custom, creds, runtime?.pageFetcher),
  };
}

/**
 * Builds the `fetchPage` a module receives: the host's page fetcher with this
 * call's URL, `format` and cancellation as its defaults.
 *
 * A request's headers are the module's configured `target` ones, matched per
 * hop, plus whatever the module passes for that call — never its `api` ones, so
 * delegating cannot carry a module's own credential to a page.
 *
 * @param pageFetcher - The page fetcher this load lends.
 * @param url - The URL of the call in progress.
 * @param format - The call's `format`.
 * @param signal - The call's cancellation signal.
 * @param headers - The headers configured for this provider's targets.
 * @returns A function a module calls instead of implementing HTTP itself.
 */
function fetchPageFor(
  pageFetcher: PageFetcher | undefined,
  url: string,
  format: FetchFormat,
  signal?: AbortSignal,
  headers?: ProviderHeaders,
) {
  const fetcher = pageFetcher ?? systemPageFetcher;
  const configuredFor = (origin: string) => targetHeadersFor(headers, origin);
  return (options?: FetchPageOptions) => {
    // A module is loaded as code, not type-checked: a format string passed here
    // would be read as `options` and silently lose its format, so it is refused.
    if (typeof options === "string") {
      throw new TypeError("fetchPage takes an options object, not a format string");
    }
    const extra = options?.headers ?? {};
    for (const [name, value] of Object.entries(extra)) {
      // Code, so an unusable header is a bug to report rather than drop: the
      // name is named and the value is never echoed.
      if (!isValidHeader(name, value)) {
        throw new Error(`fetchPage: unusable request header "${name}"`);
      }
    }
    const target = options?.url ?? url;
    // The module's own headers belong to the page it asked for, not to wherever
    // a redirect takes the request — the same per-origin rule the config obeys.
    const asked = originOfUrl(target);
    return fetcher.fetch(target, options?.format ?? format, {
      signal,
      headersFor: (origin) =>
        mergeHeaders(configuredFor(origin), origin === asked ? extra : undefined),
    });
  };
}

/**
 * Wraps a module's capabilities in the adapter interface the tools and
 * `fetchUrlContent` speak, adding what the host owes the module (this call's
 * credentials, and a `fetchPage` bound to the call) and checking the shape the
 * host is about to consume.
 *
 * @param custom - The module's snapshot; its callbacks are already bound to the export.
 * @param creds - The credentials resolved for this call.
 * @param pageFetcher - The page fetcher this load lends, for a module that delegates.
 * @returns An adapter implementing whichever capabilities the module declares.
 */
function adaptProvider(
  custom: LoadedProvider,
  creds: ProviderCredentials,
  pageFetcher: PageFetcher | undefined,
): ProviderAdapter {
  const base = { name: custom.name, label: custom.label };
  const resolved = {
    ...creds,
    apiKey: creds.apiKey || undefined,
    baseUrl: creds.baseUrl || undefined,
  };

  // The callbacks are the snapshot's bound methods; the context is the call's
  // own, extended with what the host owes the module — credentials and, for
  // fetch, `fetchPage` bound to this call's URL, format and signal (ADR 0002).
  const wrapSearch = (run: ModuleSearch) => async (query: string, context: SearchContext) =>
    checkSearchResponse(custom.name, await run(query, { ...context, creds: resolved }));
  const wrapFetch =
    (run: ModuleFetch) => async (url: string, format: FetchFormat, context: FetchContext) =>
      checkFetchResponse(
        custom.name,
        await run(url, format, {
          ...context,
          creds: resolved,
          fetchPage: fetchPageFor(pageFetcher, url, format, context.signal, resolved.headers),
        }),
      );

  if (custom.kind === "both") {
    return { ...base, search: wrapSearch(custom.search), fetch: wrapFetch(custom.fetch) };
  }
  if (custom.kind === "search") return { ...base, search: wrapSearch(custom.search) };
  return { ...base, fetch: wrapFetch(custom.fetch) };
}

/**
 * Rejects a search result the tools cannot render. An empty list is a valid
 * answer; only a wrong shape is an error, and the message names the provider and
 * the field, never the payload.
 *
 * @param providerName - The module that answered, for the message.
 * @param response - What the module returned.
 * @returns The response, unchanged.
 * @throws Error naming the provider and the offending field.
 */
function checkSearchResponse(providerName: string, response: unknown): SearchResponse {
  const invalid = (where: string) =>
    new Error(`Provider "${providerName}" returned an invalid search response (${where})`);
  if (typeof response !== "object" || response === null) throw invalid("expected an object");
  const { results } = response as Record<string, unknown>;
  if (!Array.isArray(results)) throw invalid("results is not an array");
  for (const [index, result] of results.entries()) {
    if (typeof result !== "object" || result === null)
      throw invalid(`results[${index}] is not an object`);
    for (const field of ["title", "url", "snippet"] as const) {
      if (typeof (result as Record<string, unknown>)[field] !== "string") {
        throw invalid(`results[${index}].${field} is not a string`);
      }
    }
  }
  return response as SearchResponse;
}

/**
 * Rejects a fetch result the tools cannot render.
 *
 * @param providerName - The module that answered, for the message.
 * @param response - What the module returned.
 * @returns The response, unchanged.
 * @throws Error naming the provider and the offending field.
 */
function checkFetchResponse(providerName: string, response: unknown): FetchResponse {
  const invalid = (where: string) =>
    new Error(`Provider "${providerName}" returned an invalid fetch response (${where})`);
  if (typeof response !== "object" || response === null) throw invalid("expected an object");
  const { text, title, contentType, contentLength } = response as Record<string, unknown>;
  if (typeof text !== "string") throw invalid("text is not a string");
  if (title !== undefined && typeof title !== "string") throw invalid("title is not a string");
  if (contentType !== undefined && typeof contentType !== "string") {
    throw invalid("contentType is not a string");
  }
  if (contentLength !== undefined && typeof contentLength !== "number") {
    throw invalid("contentLength is not a number");
  }
  return response as FetchResponse;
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
