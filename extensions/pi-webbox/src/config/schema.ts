/**
 * The config file's schema: what a valid config is.
 *
 * Every field is optional and unknown keys pass through
 * (`additionalProperties: true`) so a config carrying unknown or unrelated keys
 * keeps working — the `/webbox` save path rewrites the file and must not drop
 * what it does not understand. Repairing a config that fails this check is
 * `salvage.ts`.
 */

import { type Static, Type } from "typebox";

import { BYTE_SIZE_JSON_PATTERN, BYTE_SIZE_WITH_UNIT_JSON_PATTERN } from "#src/support/bytes.ts";
import { DURATION_JSON_PATTERN } from "#src/support/duration.ts";

import { GuidanceFieldsSchema } from "./guidance.ts";

// The per-tool wrapper is this package's concept; the leaf schema
// (`GuidanceFieldsSchema`) is provider-agnostic and lives in `guidance.ts`.
const WebToolsGuidanceSchema = Type.Object(
  {
    search: Type.Optional(GuidanceFieldsSchema),
    fetch: Type.Optional(GuidanceFieldsSchema),
  },
  { additionalProperties: true },
);

export const GitHubInterceptorOptionsSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    maxRepoSize: Type.Optional(Type.String({ pattern: BYTE_SIZE_WITH_UNIT_JSON_PATTERN })),
    cloneTimeout: Type.Optional(Type.String({ pattern: DURATION_JSON_PATTERN })),
    clonePath: Type.Optional(Type.String()),
  },
  { additionalProperties: true },
);

export type GitHubInterceptorOptions = Static<typeof GitHubInterceptorOptionsSchema>;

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
// instance, or one per capability (`{ search, fetch, answer }`) for a provider
// whose endpoints are separate instances. A string answers every capability, the
// way the single-object declaration does.
const BaseUrlEntrySchema = Type.Union([
  Type.String(),
  Type.Object(
    {
      search: Type.Optional(Type.String()),
      fetch: Type.Optional(Type.String()),
      answer: Type.Optional(Type.String()),
    },
    { additionalProperties: true },
  ),
]);

const ByteSizeConfigSchema = Type.Union([
  Type.Integer({ minimum: 1 }),
  Type.String({ pattern: BYTE_SIZE_JSON_PATTERN }),
]);

// A number is minutes; a string carries its own unit (ms, s, m, h, d).
const DurationConfigSchema = Type.Union([
  Type.Number({ minimum: 1 }),
  Type.String({ pattern: DURATION_JSON_PATTERN }),
]);

const ContentCacheConfigSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    ttl: Type.Optional(DurationConfigSchema),
    maxEntries: Type.Optional(Type.Integer({ minimum: 1 })),
    maxSize: Type.Optional(ByteSizeConfigSchema),
  },
  { additionalProperties: true },
);

const FetchConfigSchema = Type.Object(
  {
    maxDownloadSize: Type.Optional(ByteSizeConfigSchema),
    cache: Type.Optional(ContentCacheConfigSchema),
  },
  { additionalProperties: true },
);

const InterceptorsConfigSchema = Type.Object(
  {
    // Boolean shorthand or per-field overrides. `enabled: false` inside the
    // object form is allowed but redundant — use the top-level `false`.
    github: Type.Optional(Type.Union([Type.Boolean(), GitHubInterceptorOptionsSchema])),
  },
  { additionalProperties: true },
);

// One key with shared and per-slot shapes (ADR 0002): a string is a shared
// choice for search and fetch; an object chooses per slot, where an omitted field
// takes that slot's default and an explicit `null` disables the tool. Search and
// fetch accept an ordered provider list (first is primary, rest are fallbacks),
// while answer stays a single provider or null. Typed via `Value.Errors`'s paths,
// so a wrongly typed field loses the whole `provider` key and every tool falls
// back to its default (for `answer`: off).
const ProviderSingleSlotSchema = Type.Union([Type.String(), Type.Null()]);
const ProviderChainSlotSchema = Type.Union([
  Type.String(),
  Type.Array(Type.String(), { minItems: 1 }),
  Type.Null(),
]);

const ProviderSelectionSchema = Type.Union([
  Type.String(),
  Type.Object(
    {
      search: Type.Optional(ProviderChainSlotSchema),
      fetch: Type.Optional(ProviderChainSlotSchema),
      answer: Type.Optional(ProviderSingleSlotSchema),
    },
    { additionalProperties: true },
  ),
]);

export const WebToolsConfigSchema = Type.Object(
  {
    provider: Type.Optional(ProviderSelectionSchema),
    // Deliberately untyped in the loader schema: a value of the wrong shape must
    // reach `proxySettingsFor` and fail its path closed, not be salvaged away
    // into `direct`. The published editor schema still types valid shapes. See ADR 0005.
    proxy: Type.Optional(Type.Unknown()),
    apiKeys: Type.Optional(Type.Record(Type.String(), Type.String())),
    baseUrls: Type.Optional(Type.Record(Type.String(), BaseUrlEntrySchema)),
    headers: Type.Optional(Type.Record(Type.String(), ProviderHeadersSchema)),
    options: Type.Optional(Type.Record(Type.String(), Type.Record(Type.String(), Type.String()))),
    guidance: Type.Optional(WebToolsGuidanceSchema),
    interceptors: Type.Optional(InterceptorsConfigSchema),
    fetch: Type.Optional(FetchConfigSchema),
  },
  { additionalProperties: true },
);

export type WebToolsConfig = Static<typeof WebToolsConfigSchema>;
