/**
 * The config file's schema and its per-field salvage rule.
 *
 * Every field is optional and unknown keys pass through
 * (`additionalProperties: true`) so a config carrying legacy or unrelated keys
 * keeps working — the `/webbox` save path rewrites the file and must not drop
 * what it does not understand.
 */

import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

import { GuidanceFieldsSchema } from "./guidance.ts";

// The per-tool wrapper is this package's concept; the leaf schema
// (`GuidanceFieldsSchema`) is provider-agnostic and lives in `guidance.ts`. This
// file only composes the per-slot shell around it.
const WebToolsGuidanceSchema = Type.Object(
  {
    search: Type.Optional(GuidanceFieldsSchema),
    fetch: Type.Optional(GuidanceFieldsSchema),
  },
  { additionalProperties: true },
);

const GitHubInterceptorOptionsSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    maxRepoSizeMB: Type.Optional(Type.Number()),
    cloneTimeoutSeconds: Type.Optional(Type.Number()),
    clonePath: Type.Optional(Type.String()),
  },
  { additionalProperties: true },
);

// Custom request headers, per provider. `api` goes to the provider's own
// service; `target` is keyed by origin (or `"*"`) and goes to the page being
// fetched. Values are validated where they are read (see `headers.ts`), so a
// bad entry is dropped instead of invalidating the file.
const ProviderHeadersSchema = Type.Object(
  {
    api: Type.Optional(Type.Record(Type.String(), Type.String())),
    target: Type.Optional(Type.Record(Type.String(), Type.Record(Type.String(), Type.String()))),
  },
  { additionalProperties: true },
);

// `baseUrls.<provider>` holds one URL for a provider whose endpoints are one
// instance, or one per capability (`{ search, fetch }`) for a provider whose
// endpoints are separate instances. A string answers both, the way the
// single-object declaration does.
const BaseUrlEntrySchema = Type.Union([
  Type.String(),
  Type.Object(
    {
      search: Type.Optional(Type.String()),
      fetch: Type.Optional(Type.String()),
    },
    { additionalProperties: true },
  ),
]);

const InterceptorsConfigSchema = Type.Object(
  {
    // Boolean shorthand or per-field overrides. `enabled: false` inside the
    // object form is allowed but redundant — use the top-level `false`.
    github: Type.Optional(Type.Union([Type.Boolean(), GitHubInterceptorOptionsSchema])),
  },
  { additionalProperties: true },
);

// One key, two shapes with different jobs (ADR 0002): a string is a shared
// choice for both tools; an object chooses per slot, where an omitted field
// takes that slot's default and an explicit `null` disables the tool. Typed via
// `Value.Errors`'s paths, so a wrongly typed field loses the whole `provider`
// key and both tools fall back to their defaults.
const ProviderSlotSchema = Type.Union([Type.String(), Type.Null()]);

const ProviderSelectionSchema = Type.Union([
  Type.String(),
  Type.Object(
    {
      search: Type.Optional(ProviderSlotSchema),
      fetch: Type.Optional(ProviderSlotSchema),
    },
    { additionalProperties: true },
  ),
]);

export const WebToolsConfigSchema = Type.Object(
  {
    provider: Type.Optional(ProviderSelectionSchema),
    // Deliberately untyped: a value of the wrong shape must reach `proxySettingsFor`
    // and fail its path closed, not be salvaged away into `direct`. See ADR 0005.
    proxy: Type.Optional(Type.Unknown()),
    apiKeys: Type.Optional(Type.Record(Type.String(), Type.String())),
    baseUrls: Type.Optional(Type.Record(Type.String(), BaseUrlEntrySchema)),
    headers: Type.Optional(Type.Record(Type.String(), ProviderHeadersSchema)),
    guidance: Type.Optional(WebToolsGuidanceSchema),
    interceptors: Type.Optional(InterceptorsConfigSchema),
  },
  { additionalProperties: true },
);

export type WebToolsConfig = Static<typeof WebToolsConfigSchema>;

/**
 * Splits a `Value.Errors` `instancePath` into JSON-pointer segments.
 *
 * @param instancePath - The escaped pointer (`""` for the root).
 * @returns The decoded segments.
 */
const pointerSegments = (instancePath: string): string[] =>
  instancePath === ""
    ? []
    : instancePath
        .split("/")
        .slice(1)
        .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));

/**
 * Deletes the value at `segs`, widening to the nearest containing field when the
 * path descends into an array: deleting one element would leave a sparse hole
 * that still fails validation, so the whole array field falls back instead.
 *
 * @param root - The config to mutate.
 * @param segs - The decoded pointer segments.
 * @returns Whether something was deleted (`false` when an ancestor is gone).
 */
const deleteAtPointer = (root: Record<string, unknown>, segs: string[]): boolean => {
  let parent: Record<string, unknown> = root;
  for (let i = 0; i < segs.length - 1; i++) {
    const next = parent[segs[i] as string];
    if (next === null || typeof next !== "object") return false;
    if (Array.isArray(next)) {
      delete parent[segs[i] as string];
      return true;
    }
    parent = next as Record<string, unknown>;
  }
  const leaf = segs[segs.length - 1] as string;
  if (!(leaf in parent)) return false;
  delete parent[leaf];
  return true;
};

/**
 * Per-field salvage of a config that fails the whole-schema check: delete only
 * the paths `Value.Errors` names, so one wrong-typed leaf costs that field
 * alone. Deletions are schema-driven and unknown keys report no errors, so the
 * pass-through contract holds. A round that deletes nothing, or a config still
 * failing after the bounded passes, degrades to `{}`.
 *
 * @param raw - The object read from disk.
 * @returns The salvaged config, or `undefined` when it cannot be salvaged.
 */
export const salvageConfig = (raw: object): WebToolsConfig | undefined => {
  const cfg = structuredClone(raw) as Record<string, unknown>;
  for (let pass = 0; pass < 5; pass++) {
    const errors = [...Value.Errors(WebToolsConfigSchema, cfg)];
    if (errors.length === 0) return cfg as WebToolsConfig;
    let deleted = false;
    for (const e of errors) {
      const segs = pointerSegments(e.instancePath);
      if (segs.length === 0) return undefined; // root itself invalid — unsalvageable
      if (deleteAtPointer(cfg, segs)) deleted = true;
    }
    if (!deleted) return undefined;
  }
  return Value.Check(WebToolsConfigSchema, cfg) ? (cfg as WebToolsConfig) : undefined;
};
