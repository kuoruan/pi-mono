/**
 * The user-provider module contract: one single-read validation pass over an
 * untrusted export, producing either a snapshot ProviderDefinition or the
 * diagnostic that explains why the module is skipped.
 */

import { PROVIDER_TOOLS } from "#src/constants.ts";
import { isHttpUrl } from "#src/support/url.ts";
import { isRecord } from "#src/support/values.ts";

import type {
  AnswerOperation,
  BaseUrlDeclaration,
  BaseUrlsByCapability,
  BatchFetchOperation,
  FetchOperation,
  FetchQualityCheck,
  ProviderConnection,
  ProviderDefinition,
  ProviderModuleMeta,
  ProviderOptionDeclaration,
  SearchFilterKey,
  SearchFilterPolicy,
  SearchOperation,
  SingleUrlFetchOperation,
} from "./types.ts";
import { hasSearchFilterKeys, isSearchFilterKey, SEARCH_FILTER_KEYS } from "./types.ts";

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
  if (!Array.isArray(value)) {
    return { ok: false, reason: `${field} must be an array of non-empty strings when set` };
  }
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      return { ok: false, reason: `${field} must be an array of non-empty strings when set` };
    }
    names.push(entry);
  }
  return { ok: true, value: names };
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
  const required = block.required;
  if (typeof required !== "boolean") {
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
      required,
      env: env.value,
      ...(fallback.value === undefined ? {} : { default: fallback.value }),
    },
  };
}

function readApiKeyDeclaration(value: unknown): Read<ProviderConnection["apiKey"]> {
  if (value === undefined) return { ok: true, value: undefined };
  if (!isRecord(value)) {
    return { ok: false, reason: "connection.apiKey must be an object when set" };
  }
  const required = value.required;
  if (typeof required !== "boolean") {
    return { ok: false, reason: "connection.apiKey.required must be a boolean" };
  }
  const env = readEnvList("connection.apiKey.env", value.env);
  if (!env.ok) return env;
  return { ok: true, value: { required, env: env.value } };
}

interface PerCapabilityBaseUrlEntry {
  tool: (typeof PROVIDER_TOOLS)[number];
  entry: unknown;
}

function readSplitBaseUrls(
  perCapability: ReadonlyArray<PerCapabilityBaseUrlEntry>,
): Read<BaseUrlsByCapability> {
  const split: BaseUrlsByCapability = {};
  for (const { tool, entry } of perCapability) {
    if (!isRecord(entry)) {
      return { ok: false, reason: `connection.baseUrl.${tool} must be an object when set` };
    }
    const read = readBaseUrlDeclaration(`connection.baseUrl.${tool}`, entry);
    if (!read.ok) return read;
    split[tool] = read.value;
  }
  return { ok: true, value: split };
}

function readBaseUrlSpec(value: unknown): Read<ProviderConnection["baseUrl"]> {
  if (value === undefined) return { ok: true, value: undefined };
  if (!isRecord(value)) {
    return { ok: false, reason: "connection.baseUrl must be an object when set" };
  }
  // The capability keys tell the shared and per-capability forms apart: one
  // declaration covering every capability, or one per capability. Keying on them rather than on
  // `required` keeps a missing `required` reported as exactly that.
  const perCapability = PROVIDER_TOOLS.flatMap((tool) => {
    // Read once: a module object may define a getter, and validating one value
    // while reading another is how a declaration ends up split.
    const entry = value[tool];
    return entry === undefined ? [] : [{ tool, entry }];
  });
  if (perCapability.length === 0) {
    const single = readBaseUrlDeclaration("connection.baseUrl", value);
    return single.ok ? { ok: true, value: single.value } : single;
  }
  if ("required" in value) {
    return {
      ok: false,
      reason: "connection.baseUrl must not mix a shared declaration with per-capability ones",
    };
  }
  const split = readSplitBaseUrls(perCapability);
  return split.ok ? { ok: true, value: split.value } : split;
}

/**
 * Reads a module's `connection` declaration exactly once.
 *
 * @param value - The value as read from the module.
 * @returns The declaration (absent when unset), or the reason it is not usable.
 */
function readConnection(value: unknown): Read<ProviderConnection | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (!isRecord(value)) {
    return { ok: false, reason: "connection must be an object when set" };
  }

  const apiKey = readApiKeyDeclaration(value.apiKey);
  if (!apiKey.ok) return apiKey;
  const baseUrl = readBaseUrlSpec(value.baseUrl);
  if (!baseUrl.ok) return baseUrl;

  const connection: ProviderConnection = {};
  if (apiKey.value !== undefined) connection.apiKey = apiKey.value;
  if (baseUrl.value !== undefined) connection.baseUrl = baseUrl.value;
  return { ok: true, value: connection };
}

/**
 * Reads a module's optional search-filter policy and snapshots its supported
 * keys once.
 *
 * @param path - Where the declaration sits, for diagnostics.
 * @param value - The value as read from the operation object.
 * @param provider - The exported provider used as `this` for `validate`.
 * @returns The policy (absent when unset), or the reason it is not usable.
 */
function readSearchFilters(
  value: unknown,
  path: string,
  provider: object,
): Read<SearchFilterPolicy | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (!isRecord(value)) {
    return { ok: false, reason: `${path} must be an object when set` };
  }
  const declared = value.supportedKeys;
  if (!Array.isArray(declared) || declared.length === 0) {
    return {
      ok: false,
      reason: `${path}.supportedKeys must be a non-empty array of filter keys`,
    };
  }
  const supportedKeys: SearchFilterKey[] = [];
  for (const entry of declared) {
    if (!isSearchFilterKey(entry)) {
      return {
        ok: false,
        reason: `${path}.supportedKeys entries must be one of: ${SEARCH_FILTER_KEYS.join(", ")}`,
      };
    }
    if (supportedKeys.includes(entry)) {
      return { ok: false, reason: `${path}.supportedKeys must not repeat "${entry}"` };
    }
    supportedKeys.push(entry);
  }
  if (!hasSearchFilterKeys(supportedKeys)) {
    return {
      ok: false,
      reason: `${path}.supportedKeys must be a non-empty array of filter keys`,
    };
  }
  const validate = value.validate;
  if (validate !== undefined && typeof validate !== "function") {
    return { ok: false, reason: `${path}.validate must be a function when set` };
  }
  const policy: SearchFilterPolicy = {
    supportedKeys,
    ...(validate === undefined
      ? {}
      : {
          validate: bindProviderMethod<SearchFilterPolicy["validate"]>(validate, provider),
        }),
  };
  return { ok: true, value: policy };
}

function readOperationRecord(
  field: string,
  value: unknown,
  shape: string,
): Read<Record<string, unknown>> {
  if (typeof value === "function") {
    return {
      ok: false,
      reason: `${field} must be an operation object with ${shape}, not a function`,
    };
  }
  if (!isRecord(value)) {
    return { ok: false, reason: `${field} must be an operation object with ${shape} when set` };
  }
  return { ok: true, value };
}

function readHeaderUsage(value: unknown): Read<ProviderDefinition["headers"]> {
  if (value === undefined) return { ok: true, value: undefined };
  if (!isRecord(value)) return { ok: false, reason: "headers must be an object when set" };
  const usage: { api?: boolean; target?: boolean } = {};
  for (const field of ["api", "target"] as const) {
    const entry = value[field];
    if (entry === undefined) continue;
    if (typeof entry !== "boolean") {
      return { ok: false, reason: `headers.${field} must be a boolean when set` };
    }
    usage[field] = entry;
  }
  return { ok: true, value: usage };
}

function readOptionDeclaration(path: string, value: unknown): Read<ProviderOptionDeclaration> {
  if (!isRecord(value)) return { ok: false, reason: `${path} must be an object when set` };
  const env = readEnvList(`${path}.env`, value.env);
  if (!env.ok) return env;
  const fallback = readStringField(`${path}.default`, value.default);
  if (!fallback.ok) return fallback;
  return {
    ok: true,
    value: {
      env: env.value,
      ...(fallback.value === undefined ? {} : { default: fallback.value }),
    },
  };
}

function readOptionsDeclaration(
  value: unknown,
): Read<Readonly<Record<string, ProviderOptionDeclaration>> | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (!isRecord(value)) return { ok: false, reason: "options must be an object when set" };
  const entries: [string, ProviderOptionDeclaration][] = [];
  for (const [name, entry] of Object.entries(value)) {
    if (name.trim() === "") {
      return { ok: false, reason: "options keys must be non-empty strings" };
    }
    const declaration = readOptionDeclaration(`options.${name}`, entry);
    if (!declaration.ok) return declaration;
    entries.push([name, declaration.value]);
  }
  return { ok: true, value: Object.fromEntries(entries) };
}

function bindProviderMethod<T>(method: Function, provider: object): T {
  return method.bind(provider) as T;
}

function readFetchQuality(
  record: Record<string, unknown>,
  provider: object,
): Read<FetchQualityCheck | undefined> {
  const quality = record.quality;
  if (quality === undefined) return { ok: true, value: undefined };
  if (typeof quality !== "function") {
    return { ok: false, reason: "fetch.quality must be a function when set" };
  }
  return {
    ok: true,
    value: bindProviderMethod<FetchQualityCheck>(quality, provider),
  };
}

function readSearchOperation(value: unknown, provider: object): Read<ProviderDefinition["search"]> {
  if (value === undefined) return { ok: true, value: undefined };
  const record = readOperationRecord("search", value, "run");
  if (!record.ok) return record;
  const run = record.value.run;
  if (typeof run !== "function") {
    return { ok: false, reason: "search.run must be a function" };
  }
  const declaredFilters = readSearchFilters(record.value.filters, "search.filters", provider);
  if (!declaredFilters.ok) return declaredFilters;
  const operation: SearchOperation = {
    run: bindProviderMethod<SearchOperation["run"]>(run, provider),
    ...(declaredFilters.value === undefined ? {} : { filters: declaredFilters.value }),
  };
  return { ok: true, value: operation };
}

function readFetchOperation(value: unknown, provider: object): Read<FetchOperation | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  const record = readOperationRecord("fetch", value, "run or maxBatch and runMany");
  if (!record.ok) return record;
  const quality = readFetchQuality(record.value, provider);
  if (!quality.ok) return quality;
  const qualityField = quality.value === undefined ? {} : { quality: quality.value };

  const runEntry = record.value.run;
  if (runEntry !== undefined) {
    if (typeof runEntry !== "function") {
      return { ok: false, reason: "fetch.run must be a function when set" };
    }
    if (record.value.runMany !== undefined || record.value.maxBatch !== undefined) {
      return {
        ok: false,
        reason:
          "fetch must declare either run(url, format, context) or maxBatch and runMany(urls, context), not both",
      };
    }
    const operation: SingleUrlFetchOperation = {
      run: bindProviderMethod<SingleUrlFetchOperation["run"]>(runEntry, provider),
      ...qualityField,
    };
    return { ok: true, value: operation };
  }

  const maxBatch = record.value.maxBatch;
  const runMany = record.value.runMany;
  if (runMany === undefined && maxBatch === undefined) {
    return {
      ok: false,
      reason:
        "fetch must declare either run(url, format, context) or maxBatch and runMany(urls, context)",
    };
  }
  if (typeof maxBatch !== "number" || !Number.isSafeInteger(maxBatch) || maxBatch < 1) {
    return { ok: false, reason: "fetch.maxBatch must be a positive safe integer" };
  }
  if (typeof runMany !== "function") {
    return { ok: false, reason: "fetch.runMany must be a function" };
  }
  const operation: BatchFetchOperation = {
    maxBatch,
    runMany: bindProviderMethod<BatchFetchOperation["runMany"]>(runMany, provider),
    ...qualityField,
  };
  return { ok: true, value: operation };
}

function readAnswerOperation(value: unknown, provider: object): Read<AnswerOperation | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  const record = readOperationRecord("answer", value, "run");
  if (!record.ok) return record;
  const run = record.value.run;
  if (typeof run !== "function") {
    return { ok: false, reason: "answer.run must be a function" };
  }
  const operation: AnswerOperation = {
    run: bindProviderMethod<AnswerOperation["run"]>(run, provider),
  };
  return { ok: true, value: operation };
}

/**
 * Reads one module's export once, checks it against the contract, and snapshots
 * what the rest of the loader needs. Each operation's fields are read once
 * under this per-file boundary, and its functions are bound to the exported
 * provider object so methods keep their prototype and private fields.
 *
 * @param value - The module's default export (or the module object itself).
 * @returns The snapshot, or a one-line reason the export is not a provider.
 */
export function readProviderModule(value: unknown): Read<ProviderDefinition> {
  if (!isRecord(value)) return { ok: false, reason: "default export is not an object" };
  const candidate = value;

  const name = candidate.name;
  if (typeof name !== "string" || name.trim() === "") {
    return { ok: false, reason: "name must be a non-empty string" };
  }
  const label = candidate.label;
  if (typeof label !== "string" || label.trim() === "") {
    return { ok: false, reason: "label must be a non-empty string" };
  }

  const declaredConnection = readConnection(candidate.connection);
  if (!declaredConnection.ok) return declaredConnection;
  const declaredHeaders = readHeaderUsage(candidate.headers);
  if (!declaredHeaders.ok) return declaredHeaders;
  const declaredOptions = readOptionsDeclaration(candidate.options);
  if (!declaredOptions.ok) return declaredOptions;
  const search = readSearchOperation(candidate.search, value);
  if (!search.ok) return search;
  const fetch = readFetchOperation(candidate.fetch, value);
  if (!fetch.ok) return fetch;
  const answer = readAnswerOperation(candidate.answer, value);
  if (!answer.ok) return answer;
  const meta: ProviderModuleMeta = {
    name: name.trim(),
    label: label.trim(),
    ...(declaredConnection.value ? { connection: declaredConnection.value } : {}),
    ...(declaredHeaders.value && Object.keys(declaredHeaders.value).length > 0
      ? { headers: declaredHeaders.value }
      : {}),
    ...(declaredOptions.value && Object.keys(declaredOptions.value).length > 0
      ? { options: declaredOptions.value }
      : {}),
  };
  if (search.value !== undefined) {
    return {
      ok: true,
      value: {
        ...meta,
        search: search.value,
        ...(fetch.value === undefined ? {} : { fetch: fetch.value }),
        ...(answer.value === undefined ? {} : { answer: answer.value }),
      },
    };
  }
  if (fetch.value !== undefined) {
    return {
      ok: true,
      value: {
        ...meta,
        fetch: fetch.value,
        ...(answer.value === undefined ? {} : { answer: answer.value }),
      },
    };
  }
  if (answer.value !== undefined) return { ok: true, value: { ...meta, answer: answer.value } };
  return { ok: false, reason: "a provider must implement at least one of search, fetch, answer" };
}
