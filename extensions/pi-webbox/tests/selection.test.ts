/**
 * Provider selection — the precedence rules, tested directly.
 *
 * End-to-end coverage of the same rules lives in `index.test.ts` (through the
 * registered tools). These call the module that owns the rules, so a
 * precedence change fails here in one line instead of dozens of tool calls.
 */

import { HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createSearchCallContext } from "#src/catalog/context.ts";
import { loadProviderModules } from "#src/catalog/module-loader.ts";
import { BUILTIN_PROVIDERS, providerNamesFor } from "#src/catalog/registry.ts";
import {
  isBatchFetchOperation,
  type FetchItemOutcome,
  type ProviderCatalog,
  type ProviderDefinition,
  type ProviderTool,
} from "#src/catalog/types.ts";
import { applyBaseUrlEdit } from "#src/config/base-urls.ts";
import { readConfig } from "#src/config/config.ts";
import { ConfigDraft, updateProviderEntry } from "#src/config/draft.ts";
import {
  missingRequirementMessage,
  requirementNoun,
  resolveProvider,
  resolveProviderByName,
  type ProviderReadiness,
  type ResolvedValue,
} from "#src/config/provider-resolution.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import type { ActiveProvider } from "#src/config/slots.ts";
import {
  activeProviderOf,
  isSlotEnabled,
  resolveSlot,
  resolveToolScope,
} from "#src/config/slots.ts";
import { providerStatus } from "#src/config/status.ts";
import {
  JINA_DEFAULT_READER_URL,
  JINA_DEFAULT_SEARCH_URL,
  JINA_PROVIDER_META,
} from "#src/providers/jina.ts";
import { SEARXNG_DEFAULT_URL, SEARXNG_PROVIDER_META } from "#src/providers/searxng.ts";
import { TAVILY_PROVIDER_META } from "#src/providers/tavily.ts";
import { getVisibleProviderNames, prepareProvider } from "#src/runtime/prepare.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";

let catalog: ProviderCatalog;

function resolveApiKey(
  providerCatalog: ProviderCatalog,
  name: string,
  config: WebToolsConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedValue {
  return resolveProviderByName(providerCatalog, name, config, env)?.apiKey ?? { source: "unset" };
}

function resolveBaseUrl(
  providerCatalog: ProviderCatalog,
  name: string,
  config: WebToolsConfig,
  scope: ProviderTool | undefined,
): ResolvedValue {
  return (
    resolveProviderByName(providerCatalog, name, config, process.env)?.connection(scope)
      .baseUrl ?? {
      source: "unset",
    }
  );
}

function providerReadiness(
  _catalog: ProviderCatalog,
  meta: ProviderDefinition,
  config: WebToolsConfig,
  scope: ProviderTool | undefined,
): ProviderReadiness {
  return resolveProvider(meta, config, process.env).readiness(scope);
}

function providerReadinessForAll(
  _catalog: ProviderCatalog,
  meta: ProviderDefinition,
  config: WebToolsConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProviderReadiness {
  return resolveProvider(meta, config, env).readinessAll;
}

// Only the base-URL test issues a request; the adapter answers `fetch`, which
// msw intercepts here.
const { stub } = useProviderServer();

beforeEach(async () => {
  catalog = await loadProviderModules({ builtin: BUILTIN_PROVIDERS });
});

// A provider with no connection declaration: nothing to resolve, nothing to
// prompt for, and it is ready as soon as it exists.
const FETCH_ONLY: ProviderDefinition = {
  name: "fetchonly",
  label: "Fetch Only",
  fetch: {
    maxBatch: 1,
    runMany: async (urls) =>
      urls.map((url) => ({ ok: true as const, url, response: { text: "" } })),
  },
};

const slot = (config: WebToolsConfig, tool: ProviderTool) => resolveSlot(catalog, config, tool);

const enabled = (config: WebToolsConfig) => {
  const scope = resolveToolScope(catalog, config);
  return [isSlotEnabled(scope.search), isSlotEnabled(scope.fetch)];
};

describe("resolveSlot — defaults and the two forms", () => {
  it("defaults each slot when the config says nothing", () => {
    for (const config of [{}, { provider: {} }, { provider: "   " }] as WebToolsConfig[]) {
      expect(slot(config, "search")).toEqual({
        kind: "provider",
        provider: { name: "duckduckgo", source: "default" },
      });
      expect(slot(config, "fetch")).toEqual({
        kind: "provider",
        provider: { name: "http", source: "default" },
      });
    }
  });

  it("serves both slots from a string", () => {
    const config: WebToolsConfig = { provider: "exa" };
    expect(slot(config, "search")).toMatchObject({
      kind: "provider",
      provider: { name: "exa", source: "config" },
    });
    expect(slot(config, "fetch")).toMatchObject({
      kind: "provider",
      provider: { name: "exa", source: "config" },
    });
  });

  it("falls back to http for a shared provider that cannot fetch", () => {
    expect(slot({ provider: "brave" }, "fetch")).toEqual({
      kind: "provider",
      provider: { name: "http", source: "fallback", fallbackFrom: "brave" },
    });
    // The search side still uses the shared name.
    expect(slot({ provider: "brave" }, "search")).toMatchObject({
      provider: { name: "brave", source: "config" },
    });
  });

  it("does not fall back for a shared provider that cannot search", () => {
    expect(slot({ provider: "http" }, "search")).toEqual({
      kind: "invalid",
      problem: 'Provider "http" cannot search',
    });
    expect(slot({ provider: "http" }, "fetch")).toMatchObject({
      kind: "provider",
      provider: { name: "http", source: "config" },
    });
  });

  it("leaves an omitted object field on its default", () => {
    expect(slot({ provider: { fetch: "exa" } }, "search")).toMatchObject({
      provider: { name: "duckduckgo", source: "default" },
    });
    expect(slot({ provider: { search: "exa" } }, "fetch")).toMatchObject({
      provider: { name: "http", source: "default" },
    });
    expect(slot({ provider: { search: "exa", fetch: "tavily" } }, "fetch")).toMatchObject({
      provider: { name: "tavily", source: "config" },
    });
  });

  it("disables only an explicit null, and says which null it was", () => {
    expect(slot({ provider: { search: null } }, "search")).toEqual({
      kind: "disabled",
      reason: "null",
    });
    expect(slot({ provider: { search: null } }, "fetch")).toMatchObject({
      provider: { name: "http", source: "default" },
    });
    expect(slot({ provider: { search: null, fetch: null } }, "fetch")).toEqual({
      kind: "disabled",
      reason: "null",
    });
    // Nothing named it and it has no default: off, but not because anyone asked.
    expect(slot({ provider: { search: "brave" } }, "answer")).toEqual({
      kind: "disabled",
      reason: "unset",
    });
  });

  it("treats a blank field as omitted", () => {
    expect(slot({ provider: { search: "  ", fetch: "exa" } }, "search")).toMatchObject({
      provider: { name: "duckduckgo", source: "default" },
    });
  });

  it("reports a capability mismatch in the object form instead of substituting", () => {
    expect(slot({ provider: { fetch: "brave" } }, "fetch")).toEqual({
      kind: "invalid",
      problem: 'Provider "brave" cannot fetch',
    });
    expect(slot({ provider: { search: "http" } }, "search")).toMatchObject({ kind: "invalid" });
  });

  it("reports an unknown name on its own slot without touching the other", () => {
    const config: WebToolsConfig = { provider: { search: "bogus" } };
    expect(slot(config, "search")).toEqual({
      kind: "invalid",
      problem: 'Unknown provider: "bogus"',
    });
    expect(slot(config, "fetch")).toMatchObject({
      kind: "provider",
      provider: { name: "http", source: "default" },
    });
  });

  it("resolves an ordered provider list into primary plus fallbacks", () => {
    expect(slot({ provider: { search: [" brave ", "exa", "tavily"] } }, "search")).toEqual({
      kind: "provider",
      provider: { name: "brave", source: "config", fallbacks: ["exa", "tavily"] },
    });
    // A one-element list resolves to the same shape as the single-name form.
    expect(slot({ provider: { fetch: ["exa"] } }, "fetch")).toEqual({
      kind: "provider",
      provider: { name: "exa", source: "config" },
    });
  });

  it("rejects malformed, duplicate or incompatible provider lists", () => {
    expect(slot({ provider: { search: [] } }, "search")).toEqual({
      kind: "invalid",
      problem: "Provider list must contain at least one provider",
    });
    expect(slot({ provider: { search: ["brave", "  "] } }, "search")).toEqual({
      kind: "invalid",
      problem: "Provider list contains an empty provider name",
    });
    expect(slot({ provider: { search: ["brave", "brave"] } }, "search")).toEqual({
      kind: "invalid",
      problem: 'Duplicate provider in list: "brave"',
    });
    expect(slot({ provider: { search: ["brave", "bogus"] } }, "search")).toEqual({
      kind: "invalid",
      problem: 'Unknown provider: "bogus"',
    });
    expect(slot({ provider: { fetch: ["http", "brave"] } }, "fetch")).toEqual({
      kind: "invalid",
      problem: 'Provider "brave" cannot fetch',
    });
    // @ts-expect-error answer slots do not accept provider lists.
    expect(slot({ provider: { answer: ["grok"] } }, "answer")).toEqual({
      kind: "invalid",
      problem: "Provider list is not supported for answer",
    });
  });
});

describe("resolveToolScope", () => {
  it("enables a tool only for a slot that resolved a provider", () => {
    expect(enabled({})).toEqual([true, true]);
    expect(enabled({ provider: "exa" })).toEqual([true, true]);
    // The shared fallback registers web_fetch.
    expect(enabled({ provider: "brave" })).toEqual([true, true]);
    expect(enabled({ provider: { search: "exa" } })).toEqual([true, true]);
    expect(enabled({ provider: { search: null } })).toEqual([false, true]);
    expect(enabled({ provider: { search: null, fetch: null } })).toEqual([false, false]);
    // A slot error unregisters that tool only.
    expect(enabled({ provider: { fetch: "brave" } })).toEqual([true, false]);
    expect(enabled({ provider: { search: "bogus" } })).toEqual([false, true]);
  });
});

describe("resolveApiKey", () => {
  it("prefers the provider env var", () => {
    process.env.TAVILY_API_KEY = "env-key";
    expect(resolveApiKey(catalog, "tavily", { apiKeys: { tavily: "cfg-key" } })).toEqual({
      value: "env-key",
      source: "env",
      envVar: "TAVILY_API_KEY",
    });
  });

  it("honours the second declared env var (youcom: YDC_API_KEY)", () => {
    process.env.YDC_API_KEY = "ydc";
    expect(resolveApiKey(catalog, "youcom", {})).toEqual({
      value: "ydc",
      source: "env",
      envVar: "YDC_API_KEY",
    });
  });

  it("prefers the first declared env var over the second", () => {
    process.env.YDC_API_KEY = "ydc";
    process.env.YOUCOM_API_KEY = "primary";
    expect(resolveApiKey(catalog, "youcom", {})).toEqual({
      value: "primary",
      source: "env",
      envVar: "YOUCOM_API_KEY",
    });
  });

  it("falls back to config.apiKeys", () => {
    expect(resolveApiKey(catalog, "tavily", { apiKeys: { tavily: "  cfg-key  " } })).toEqual({
      value: "cfg-key",
      source: "config",
    });
  });

  it("treats a blank env var as unset", () => {
    process.env.TAVILY_API_KEY = "   ";
    expect(resolveApiKey(catalog, "tavily", { apiKeys: { tavily: "cfg" } })).toEqual({
      value: "cfg",
      source: "config",
    });
  });

  it("returns unset for an unknown provider", () => {
    expect(resolveApiKey(catalog, "bogus", { apiKeys: { bogus: "k" } })).toEqual({
      source: "unset",
    });
  });

  it("never resolves a key for a provider that declares none", async () => {
    catalog = await loadProviderModules({ builtin: [...BUILTIN_PROVIDERS, FETCH_ONLY] });
    expect(resolveApiKey(catalog, "fetchonly", { apiKeys: { fetchonly: "k" } })).toEqual({
      source: "unset",
    });
  });
});

describe("per-provider maps", () => {
  it("reads own keys only, never inherited ones", () => {
    // `{ constructor: ... }` and `Object.prototype` members must not resolve.
    const apiKeys = Object.create({ brave: "inherited" }) as Record<string, string>;
    const baseUrls = Object.create({ searxng: "http://inherited.test" }) as Record<string, string>;
    const config: WebToolsConfig = { apiKeys, baseUrls };

    expect(resolveApiKey(catalog, "brave", config).value).toBeUndefined();
    // SearXNG declares a default URL, so an inherited override must not win it.
    expect(resolveBaseUrl(catalog, "searxng", config, "search").source).toBe("default");
  });

  it("survives the file round trip for a name that collides with Object.prototype", async () => {
    // What `/webbox` writes: an own, enumerable property. Plain assignment would
    // set the prototype instead, and JSON.stringify omits it — the value would be
    // silently lost. Read side must then find it as an own key, not inherited.
    const protoCatalog = await loadProviderModules({
      builtin: [
        {
          ...FETCH_ONLY,
          name: "__proto__",
          label: "Proto",
          search: {
            async run() {
              return { results: [] };
            },
          },
          connection: { apiKey: { required: true, env: [] } },
        },
      ],
    });
    const apiKeys: Record<string, string> = {};
    Object.defineProperty(apiKeys, "__proto__", {
      value: "k",
      enumerable: true,
      writable: true,
      configurable: true,
    });
    writeConfig({ apiKeys });

    expect(resolveApiKey(protoCatalog, "__proto__", readConfig())).toEqual({
      value: "k",
      source: "config",
    });
  });
});

describe("resolveBaseUrl", () => {
  it("prefers the env var, then config, then the declared default", () => {
    process.env.SEARXNG_URL = "http://env-searx";
    expect(resolveBaseUrl(catalog, "searxng", { baseUrls: { searxng: "x" } }, "search")).toEqual({
      value: "http://env-searx",
      source: "env",
      envVar: "SEARXNG_URL",
    });
    delete process.env.SEARXNG_URL;
    expect(
      resolveBaseUrl(catalog, "searxng", { baseUrls: { searxng: "http://cfg" } }, "search"),
    ).toEqual({
      value: "http://cfg",
      source: "config",
    });
    expect(resolveBaseUrl(catalog, "searxng", {}, "search")).toEqual({
      value: SEARXNG_DEFAULT_URL,
      source: "default",
    });
  });

  it("resolves a split declaration per capability", () => {
    process.env.JINA_READER_URL = "http://reader.test:3000";
    process.env.JINA_SEARCH_URL = "http://search.test:9000";
    expect(resolveBaseUrl(catalog, "jina", {}, "fetch")).toEqual({
      value: "http://reader.test:3000",
      source: "env",
      envVar: "JINA_READER_URL",
    });
    // Each half reads its own variable: configuring one leaves the other alone.
    expect(resolveBaseUrl(catalog, "jina", {}, "search")).toEqual({
      value: "http://search.test:9000",
      source: "env",
      envVar: "JINA_SEARCH_URL",
    });
    delete process.env.JINA_READER_URL;
    delete process.env.JINA_SEARCH_URL;

    expect(
      resolveBaseUrl(catalog, "jina", { baseUrls: { jina: { search: "http://cfg" } } }, "search"),
    ).toEqual({ value: "http://cfg", source: "config" });
    // The per-capability entry names the capability; the string form is the
    // shorthand for a provider that declares one URL.
    expect(
      resolveBaseUrl(catalog, "jina", { baseUrls: { jina: { fetch: "http://cfg" } } }, "fetch"),
    ).toEqual({ value: "http://cfg", source: "config" });
    expect(
      resolveBaseUrl(catalog, "jina", { baseUrls: { jina: "http://shorthand" } }, "fetch"),
    ).toEqual({ value: "http://shorthand", source: "config" });
    expect(resolveBaseUrl(catalog, "jina", {}, "fetch")).toEqual({
      value: JINA_DEFAULT_READER_URL,
      source: "default",
    });
  });

  it("resolves the provider's own declaration for an undefined scope", () => {
    // The scope a surface passes when it lists a provider rather than a slot.
    expect(
      resolveBaseUrl(catalog, "searxng", { baseUrls: { searxng: "http://cfg" } }, undefined),
    ).toEqual({ value: "http://cfg", source: "config" });
    expect(resolveBaseUrl(catalog, "searxng", {}, undefined)).toEqual({
      value: SEARXNG_DEFAULT_URL,
      source: "default",
    });
    // Jina declares no URL of its own, so the provider-level scope has none.
    expect(
      resolveBaseUrl(catalog, "jina", { baseUrls: { jina: "http://cfg" } }, undefined),
    ).toEqual({
      source: "unset",
    });
  });

  it("ignores a per-capability entry for a provider that declares one URL", () => {
    // The object form is written for a split declaration. Honouring it here
    // would let the report and the fetch call read the same file differently.
    const config = { baseUrls: { searxng: { search: "http://only-search" } } };
    expect(resolveBaseUrl(catalog, "searxng", config, "search")).toEqual({
      value: SEARXNG_DEFAULT_URL,
      source: "default",
    });
    expect(resolveBaseUrl(catalog, "searxng", config, undefined)).toEqual({
      value: SEARXNG_DEFAULT_URL,
      source: "default",
    });
  });

  it("names the capability when a split requirement is what is missing", async () => {
    const meta: ProviderDefinition = {
      ...FETCH_ONLY,
      search: {
        async run() {
          return { results: [] };
        },
      },
      connection: { baseUrl: { fetch: { required: true, env: ["MODULE_URL"] } } },
    };
    catalog = await loadProviderModules({ builtin: [meta] });
    // The search slot needs nothing from a URL declared for fetch.
    expect(providerReadiness(catalog, meta, {}, "search")).toEqual({ ready: true, missing: [] });
    expect(providerReadiness(catalog, meta, {}, "fetch")).toEqual({
      ready: false,
      missing: [{ field: "baseUrl", tool: "fetch", env: ["MODULE_URL"] }],
    });
  });

  it("asks for no URL at the provider level when the declaration is split", () => {
    expect(
      providerReadiness(catalog, JINA_PROVIDER_META, { apiKeys: { jina: "k" } }, undefined),
    ).toEqual({
      ready: true,
      missing: [],
    });
  });

  it("keeps an unusable split URL out of the other capability", () => {
    const config = { apiKeys: { jina: "k" }, baseUrls: { jina: { fetch: "not a url" } } };
    // The fetch half is broken; the search half never reads that URL, so it runs.
    expect(providerReadiness(catalog, JINA_PROVIDER_META, config, "search")).toEqual({
      ready: true,
      missing: [],
    });
    expect(providerReadiness(catalog, JINA_PROVIDER_META, config, "fetch").missing).toEqual([
      { field: "baseUrl", tool: "fetch", env: ["JINA_READER_URL"], problem: "invalidUrl" },
    ]);
    expect(providerReadinessForAll(catalog, JINA_PROVIDER_META, config).ready).toBe(false);
  });

  it("reuses the resolved snapshots for status rows and fallback lookups", () => {
    const status = providerStatus(catalog, {});
    const brave = status.providers.find((row) => row.definition.name === "brave");
    expect(brave).toBe(status.snapshots.get("brave"));
    expect(status.snapshots.get("duckduckgo")).toBeDefined();
    expect(status.providers.map((row) => row.definition.name)).not.toContain("duckduckgo");
  });

  it("reports a split provider's missing fields in declaration order", () => {
    const config: WebToolsConfig = {
      baseUrls: { jina: { search: "not a url", fetch: "not a url" } },
    };
    // The aggregate `/webbox providers` lists and `/webbox config` marks: the key
    // is declared once, so it leads; each capability then contributes its own
    // base URL, in tool order.
    expect(providerReadinessForAll(catalog, JINA_PROVIDER_META, config).missing).toEqual([
      { field: "apiKey", env: ["JINA_API_KEY"] },
      { field: "baseUrl", tool: "search", env: ["JINA_SEARCH_URL"], problem: "invalidUrl" },
      { field: "baseUrl", tool: "fetch", env: ["JINA_READER_URL"], problem: "invalidUrl" },
    ]);
  });

  it("reports a shared URL's problem once, not once per tool", () => {
    // The shorthand is one URL for the provider, so the overview surfaces show
    // one line for it: `missing valid base URL, missing valid base URL` is what
    // reading the same declaration per capability produces.
    expect(
      providerReadinessForAll(catalog, SEARXNG_PROVIDER_META, { baseUrls: { searxng: "nope" } })
        .missing,
    ).toEqual([{ field: "baseUrl", env: ["SEARXNG_URL"], problem: "invalidUrl" }]);
  });

  it("never asks for a single-object declaration's URL per capability", () => {
    // The shorthand is one URL for the provider, so neither tool is named.
    expect(
      providerReadiness(catalog, SEARXNG_PROVIDER_META, { baseUrls: { searxng: "x" } }, "search")
        .missing,
    ).toEqual([{ field: "baseUrl", env: ["SEARXNG_URL"], problem: "invalidUrl" }]);
    expect(providerReadinessForAll(catalog, SEARXNG_PROVIDER_META, {}).ready).toBe(true);
  });

  it("is unset for providers that declare no base URL", () => {
    expect(
      resolveBaseUrl(catalog, "tavily", { baseUrls: { tavily: "http://x" } }, "search"),
    ).toEqual({
      source: "unset",
    });
  });

  it("resolves config and default for a provider that declares no env var", async () => {
    // A user module may declare only a default URL; the config knob and the
    // default still have to work, or the documented `baseUrls.<name>` is dead.
    const meta: ProviderDefinition = {
      ...FETCH_ONLY,
      connection: { baseUrl: { required: true, default: "http://module.test" } },
    };
    catalog = await loadProviderModules({ builtin: [meta] });
    expect(
      resolveBaseUrl(
        catalog,
        "fetchonly",
        { baseUrls: { fetchonly: "http://cfg.test" } },
        "search",
      ),
    ).toEqual({ value: "http://cfg.test", source: "config" });
    expect(resolveBaseUrl(catalog, "fetchonly", {}, "search")).toEqual({
      value: "http://module.test",
      source: "default",
    });
  });
});

describe("applyBaseUrlEdit", () => {
  const split = JINA_PROVIDER_META.connection.baseUrl;
  const shorthand = { required: true, env: ["SEARXNG_URL"] };

  it("passes the value through for a declaration that is not per-capability", () => {
    // The shorthand stores one URL, so there is nothing to broadcast or merge.
    expect(applyBaseUrlEdit("http://old", shorthand, "search", "http://new")).toBe("http://new");
    expect(applyBaseUrlEdit("http://old", shorthand, undefined, undefined)).toBeUndefined();
  });

  it("passes the value through when no capability is named", () => {
    expect(applyBaseUrlEdit(undefined, split, undefined, "http://provider")).toBe(
      "http://provider",
    );
  });

  it("broadcasts a stored string over every declared capability before writing one", () => {
    // A string answers for both capabilities, so editing one keeps the URL the
    // other was using instead of dropping it.
    expect(applyBaseUrlEdit("http://shared", split, "fetch", "http://reader")).toEqual({
      search: "http://shared",
      fetch: "http://reader",
    });
  });

  it("keeps the other capability when one is cleared", () => {
    expect(
      applyBaseUrlEdit({ search: "http://s", fetch: "http://r" }, split, "fetch", undefined),
    ).toEqual({ search: "http://s" });
  });

  it("drops the entry instead of leaving an empty object", () => {
    expect(applyBaseUrlEdit({ fetch: "http://r" }, split, "fetch", undefined)).toBeUndefined();
  });
});

describe("ConfigDraft", () => {
  it("updates API keys without mutating the source config and clears with undefined", () => {
    const source: WebToolsConfig = { apiKeys: { tavily: "old" } };
    const draft = ConfigDraft.from(source);
    draft.setApiKey("tavily", "new");
    expect(draft.current.apiKeys).toEqual({ tavily: "new" });
    expect(source.apiKeys).toEqual({ tavily: "old" });
    draft.setApiKey("tavily", undefined);
    expect(draft.current.apiKeys).toEqual({});
  });

  it("writes provider names like __proto__ as own map entries", () => {
    const map = updateProviderEntry({}, "__proto__", "value");
    expect(Object.hasOwn(map, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).value).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(map, "__proto__")?.value).toBe("value");
  });

  it("applies base URL edits in the provider declaration's shape", () => {
    const split = JINA_PROVIDER_META.connection.baseUrl;
    const draft = ConfigDraft.from({ baseUrls: { jina: "http://shared" } });
    draft.setBaseUrl("jina", split, "fetch", "http://reader");
    expect(draft.current.baseUrls).toEqual({
      jina: { search: "http://shared", fetch: "http://reader" },
    });
    draft.setBaseUrl("jina", split, "search", undefined);
    draft.setBaseUrl("jina", split, "fetch", undefined);
    expect(draft.current.baseUrls).toEqual({});
  });

  it("builds staged slots over an object selection, or replaces a string selection", () => {
    const untouched: WebToolsConfig = { provider: "brave" };
    expect(ConfigDraft.from(untouched).build()).toEqual(untouched);

    const draft = ConfigDraft.from({ provider: { fetch: "tavily" } });
    draft.setSlot("search", ["duckduckgo", "brave"]);
    draft.setSlot("fetch", "tavily");
    draft.setSlot("answer", null);
    expect(draft.build().provider).toEqual({
      fetch: "tavily",
      search: ["duckduckgo", "brave"],
      answer: null,
    });

    const fromString = ConfigDraft.from(untouched);
    fromString.setSlot("search", "duckduckgo");
    fromString.setSlot("fetch", "http");
    fromString.setSlot("answer", null);
    expect(fromString.build().provider).toEqual({
      search: "duckduckgo",
      fetch: "http",
      answer: null,
    });
  });
});

describe("providerReadiness", () => {
  it("counts a declared default URL as satisfied", () => {
    expect(providerReadiness(catalog, SEARXNG_PROVIDER_META, {}, "search")).toEqual({
      ready: true,
      missing: [],
    });
  });

  it("requires a key for hosted providers, and names the variable", () => {
    expect(providerReadiness(catalog, TAVILY_PROVIDER_META, {}, "search")).toEqual({
      ready: false,
      missing: [{ field: "apiKey", env: ["TAVILY_API_KEY"] }],
    });
    expect(
      providerReadiness(catalog, TAVILY_PROVIDER_META, { apiKeys: { tavily: "k" } }, "search")
        .ready,
    ).toBe(true);
  });

  it("requires a base URL when the provider declares no default", async () => {
    const meta: ProviderDefinition = {
      ...FETCH_ONLY,
      connection: { baseUrl: { required: true, env: ["MODULE_URL"] } },
    };
    catalog = await loadProviderModules({ builtin: [meta] });
    expect(providerReadiness(catalog, meta, {}, "search")).toEqual({
      ready: false,
      missing: [{ field: "baseUrl", env: ["MODULE_URL"] }],
    });
  });

  it("does not fall through to the next tier when a higher one is invalid", () => {
    process.env.SEARXNG_URL = "file:///etc/passwd";
    const resolved = resolveBaseUrl(
      catalog,
      "searxng",
      { baseUrls: { searxng: "http://cfg" } },
      "search",
    );
    // The tier is kept, the value is not: nothing downstream may inject it.
    expect(resolved).toEqual({
      source: "env",
      envVar: "SEARXNG_URL",
      problem: "invalidUrl",
    });
    expect(resolved.value).toBeUndefined();
    delete process.env.SEARXNG_URL;
  });

  it("flags a configured URL that is not http(s) instead of reporting it ready", () => {
    const config = { baseUrls: { searxng: "not a url" } };
    expect(providerReadiness(catalog, SEARXNG_PROVIDER_META, config, "search")).toEqual({
      ready: false,
      missing: [{ field: "baseUrl", env: ["SEARXNG_URL"], problem: "invalidUrl" }],
    });
    expect(
      missingRequirementMessage(
        "searxng",
        providerReadiness(catalog, SEARXNG_PROVIDER_META, config, "search").missing,
      ),
    ).toBe(
      'Provider "searxng" needs a valid http(s) base URL. Run /webbox config to configure it.',
    );
  });

  it("keeps the declared default usable", () => {
    expect(resolveBaseUrl(catalog, "searxng", {}, "search")).toEqual({
      value: SEARXNG_DEFAULT_URL,
      source: "default",
    });
  });

  it("reports nothing missing for a provider without a connection declaration", async () => {
    catalog = await loadProviderModules({ builtin: [...BUILTIN_PROVIDERS, FETCH_ONLY] });
    expect(providerReadiness(catalog, FETCH_ONLY, {}, "search").ready).toBe(true);
  });
});

describe("missingRequirementMessage", () => {
  it("names the declared variables, never a value", () => {
    expect(
      missingRequirementMessage("tavily", [{ field: "apiKey", env: ["TAVILY_API_KEY"] }]),
    ).toBe(
      'Provider "tavily" needs an API key (set TAVILY_API_KEY). Run /webbox config to configure it.',
    );
    expect(missingRequirementMessage("m", [{ field: "baseUrl", env: [] }])).toBe(
      'Provider "m" needs a base URL. Run /webbox config to configure it.',
    );
  });

  it("qualifies an unusable split URL with the capability that declared it", () => {
    expect(
      missingRequirementMessage("local", [
        { field: "baseUrl", tool: "search", env: ["LOCAL_SEARCH_URL"], problem: "invalidUrl" },
      ]),
    ).toBe(
      'Provider "local" needs a valid http(s) base URL for search. Run /webbox config to configure it.',
    );
  });
});

describe("requirementNoun", () => {
  it("keeps the qualifier before the capability and the noun", () => {
    // `/webbox status`, `/webbox providers` and the picker all print this noun,
    // so its word order cannot be each renderer's own decision.
    expect(requirementNoun({ field: "apiKey", env: ["JINA_API_KEY"] })).toBe("API key");
    expect(requirementNoun({ field: "baseUrl", env: ["SEARXNG_URL"] })).toBe("base URL");
    expect(requirementNoun({ field: "baseUrl", tool: "search", env: ["JINA_SEARCH_URL"] })).toBe(
      "search base URL",
    );
    expect(
      requirementNoun({
        field: "baseUrl",
        tool: "search",
        env: ["JINA_SEARCH_URL"],
        problem: "invalidUrl",
      }),
    ).toBe("valid search base URL");
  });
});

describe("getVisibleProviderNames", () => {
  // What a load hands in: the provider the slot resolved to, if it resolved one.
  const BRAVE_DEFAULT: ActiveProvider = { name: "brave", source: "default" };
  const boundTo = (config: WebToolsConfig, tool: ProviderTool = "search") =>
    activeProviderOf(resolveSlot(catalog, config, tool)) ?? BRAVE_DEFAULT;
  const visible = (
    config: WebToolsConfig,
    active: ActiveProvider = BRAVE_DEFAULT,
    tool: ProviderTool = "search",
  ) => getVisibleProviderNames({ catalog, config, active, tool });

  it("puts the search slot's provider first, then the other usable ones", () => {
    const config: WebToolsConfig = {
      provider: { search: "exa", fetch: "tavily" },
      apiKeys: { tavily: "a", exa: "b", serper: "c" },
    };
    expect(visible(config, boundTo(config)).names).toEqual([
      "exa",
      "duckduckgo",
      "mwmbl",
      "tavily",
      "serper",
      "searxng",
      "ollama",
    ]);
  });

  it("advertises the caller's binding first", () => {
    const config: WebToolsConfig = { provider: { fetch: "exa" } };
    expect(visible(config, boundTo(config))).toEqual({
      active: { name: "duckduckgo", source: "default" },
      names: ["duckduckgo", "mwmbl", "searxng", "ollama"],
    });
  });

  it("never lists a configured provider that cannot search", async () => {
    catalog = await loadProviderModules({ builtin: [...BUILTIN_PROVIDERS, FETCH_ONLY] });
    const config: WebToolsConfig = { apiKeys: { fetchonly: "k" } };
    const names = visible(config).names;
    expect(names).not.toContain("fetchonly");
  });

  it("offers only the ready-without-setup providers when other search-capable ones are absent", async () => {
    catalog = await loadProviderModules({
      builtin: [
        ...BUILTIN_PROVIDERS.filter((meta) => meta.name !== "brave" && meta.name !== "duckduckgo"),
        FETCH_ONLY,
      ],
    });
    expect(visible({}).names).toEqual(["mwmbl", "searxng", "ollama"]);
  });

  it("offers nothing when the catalog has no search-capable provider", async () => {
    catalog = await loadProviderModules({ builtin: [FETCH_ONLY] });
    expect(visible({}).names).toEqual([]);
  });

  it("does not put a fetch-only provider in the slot back into the enum", async () => {
    // A fetch-only name in the search slot is a slot error, so the enum falls
    // back to the search-capable providers that are ready.
    catalog = await loadProviderModules({ builtin: [...BUILTIN_PROVIDERS, FETCH_ONLY] });
    const config: WebToolsConfig = { provider: { search: "fetchonly" } };
    const { active, names } = visible(config);
    expect(active).toEqual({ name: "brave", source: "default" });
    expect(names).toEqual(["brave", "duckduckgo", "mwmbl", "searxng", "ollama"]);
  });

  it("never lists a bogus search provider", () => {
    // The search slot errors on an unknown name, so the enum advertises the
    // ready search providers and never the bogus one.
    const config: WebToolsConfig = { provider: "bogus", apiKeys: { tavily: "a" } };
    const { active, names } = visible(config);
    expect(active).toEqual({ name: "brave", source: "default" });
    expect(names).toEqual(["brave", "duckduckgo", "mwmbl", "tavily", "searxng", "ollama"]);
  });

  it("offers the providers of the capability the call needs", () => {
    const config: WebToolsConfig = { provider: { search: "brave", fetch: "http" } };
    const fetchNames = visible(config, boundTo(config, "fetch"), "fetch").names;
    expect(fetchNames).toContain("http");
    expect(fetchNames).not.toContain("perplexity");
    expect(visible(config, boundTo(config)).names).not.toContain("http");
  });

  it("offers both answer providers once both are configured, the bound one first", () => {
    const config: WebToolsConfig = { apiKeys: { grok: "x", gemini: "g" } };
    const bound: ActiveProvider = { name: "gemini", source: "config" };
    expect(visible(config, bound, "answer").names).toEqual(["gemini", "grok"]);
  });

  it("never returns an empty list while a search provider is usable", () => {
    expect(visible({}).names).toEqual(["brave", "duckduckgo", "mwmbl", "searxng", "ollama"]);
  });
});

// Exact equality, not `toThrow(string)`: that matcher is substring-based, so a
// name appended to the list (`…, http`) would still pass.
function messageOf(fn: () => void): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

describe("prepareProvider override validation", () => {
  it("names every search-capable provider in the error, never the fetch-only one", () => {
    // Written out rather than derived from the same helper the message uses, so
    // a name leaking into the list fails instead of blessing itself.
    expect(
      messageOf(() => prepareProvider(catalog, {}, { tool: "search", override: "bogus" })),
    ).toBe(
      'Unknown web_search provider: "bogus". Valid providers: brave, duckduckgo, mwmbl, tavily, serper, exa, youcom, jina, firecrawl, fastcrw, perplexity, kagi, parallel, linkup, searxng, ollama, deepseek, kimi, zai, baidu, doubao, minimax',
    );
    expect(catalog.metas.map((meta) => meta.name)).toContain("http");
  });

  it("rejects a known provider that cannot search, with the same shaped message", () => {
    expect(
      messageOf(() => prepareProvider(catalog, {}, { tool: "search", override: "http" })),
    ).toBe(
      'Unknown web_search provider: "http". Valid providers: brave, duckduckgo, mwmbl, tavily, serper, exa, youcom, jina, firecrawl, fastcrw, perplexity, kagi, parallel, linkup, searxng, ollama, deepseek, kimi, zai, baidu, doubao, minimax',
    );
  });

  it("names the capability that rejected the override", () => {
    expect(
      messageOf(() => prepareProvider(catalog, {}, { tool: "fetch", override: "perplexity" })),
    ).toBe(
      'Unknown web_fetch provider: "perplexity". Valid providers: tavily, serper, exa, youcom, jina, firecrawl, fastcrw, kagi, parallel, linkup, ollama, kimi, zai, http',
    );
  });

  it("recognizes every search-capable name as a known override", () => {
    for (const name of providerNamesFor(catalog, "search")) {
      const message = messageOf(() =>
        prepareProvider(catalog, {}, { tool: "search", override: name }),
      );
      expect(message ?? "").not.toContain(`Unknown web_search provider: "${name}"`);
    }
  });
});

describe("prepareProvider", () => {
  const KEYS = { brave: "b", tavily: "t", exa: "e" };

  it("uses the per-call override over the bound provider", () => {
    const { providerName, definition } = prepareProvider(
      catalog,
      { apiKeys: KEYS },
      {
        tool: "search",
        bound: "exa",
        override: "tavily",
      },
    );
    expect(providerName).toBe("tavily");
    expect(definition.name).toBe("tavily");
  });

  it("builds the operation for the provider it is bound to", () => {
    const config: WebToolsConfig = { provider: { search: "tavily", fetch: "exa" }, apiKeys: KEYS };
    expect(
      prepareProvider(catalog, config, {
        tool: "search",
        bound: activeProviderOf(resolveSlot(catalog, config, "search"))?.name,
      }).providerName,
    ).toBe("tavily");
    expect(
      prepareProvider(catalog, config, {
        tool: "fetch",
        bound: activeProviderOf(resolveSlot(catalog, config, "fetch"))?.name,
      }).providerName,
    ).toBe("exa");
  });

  it("ignores the file when the binding says otherwise", () => {
    // The bound provider is what the session registered; the file may already
    // say something else, and that change only lands on the next load.
    const config: WebToolsConfig = { provider: { search: "tavily" }, apiKeys: KEYS };
    expect(prepareProvider(catalog, config, { tool: "search", bound: "brave" }).providerName).toBe(
      "brave",
    );
  });

  it("rejects an unknown override", () => {
    expect(() =>
      prepareProvider(
        catalog,
        { apiKeys: KEYS },
        {
          tool: "search",
          bound: "brave",
          override: "bogus",
        },
      ),
    ).toThrow(/Unknown web_search provider/);
  });

  it("rejects a bogus bound name when the tool resolves", () => {
    expect(() => prepareProvider(catalog, {}, { tool: "search", bound: "bogus" })).toThrow(
      /Unknown provider: "bogus"/,
    );
  });

  it("fails before the operation runs when a declared requirement is missing", () => {
    expect(() => prepareProvider(catalog, {}, { tool: "search", bound: "tavily" })).toThrow(
      'Provider "tavily" needs an API key (set TAVILY_API_KEY). Run /webbox config to configure it.',
    );
  });

  it("refuses a slot whose provider lacks its capability", async () => {
    catalog = await loadProviderModules({ builtin: [...BUILTIN_PROVIDERS, FETCH_ONLY] });
    expect(() => prepareProvider(catalog, {}, { tool: "search", bound: "fetchonly" })).toThrow(
      'Provider "fetchonly" cannot search',
    );
    expect(() =>
      prepareProvider(catalog, { apiKeys: KEYS }, { tool: "fetch", bound: "brave" }),
    ).toThrow('Provider "brave" cannot fetch');
  });

  it("builds the plain-HTTP single-URL fetch operation for the fetch slot", () => {
    const prepared = prepareProvider(catalog, {}, { tool: "fetch", bound: "http" });
    expect(prepared.providerName).toBe("http");
    expect(prepared.candidate.maxBatch).toBe(1);
    expect(isBatchFetchOperation(prepared.operation)).toBe(false);
    if (isBatchFetchOperation(prepared.operation)) throw new Error("expected single-URL fetch");
    expect(typeof prepared.operation.run).toBe("function");
  });

  it("refuses to build without a binding", () => {
    expect(() => prepareProvider(catalog, { provider: "brave" }, { tool: "search" })).toThrow(
      /No search provider is bound to this tool/,
    );
    expect(() => prepareProvider(catalog, { provider: "brave" }, { tool: "fetch" })).toThrow(
      /No fetch provider is bound to this tool/,
    );
  });

  it("refuses an unusable base URL even when the field is optional", async () => {
    const meta: ProviderDefinition = {
      name: "optionalurl",
      label: "Optional URL",
      search: {
        async run() {
          return { results: [] };
        },
      },
      connection: { baseUrl: { required: false, env: ["OPTIONAL_URL"] } },
    };
    catalog = await loadProviderModules({ builtin: [meta] });
    expect(() =>
      prepareProvider(
        catalog,
        { baseUrls: { optionalurl: "not a url" } },
        {
          tool: "search",
          bound: "optionalurl",
        },
      ),
    ).toThrow('Provider "optionalurl" needs a valid http(s) base URL.');
  });

  it("never calls the operation when the base URL is unusable", async () => {
    // The value is reported with its source; the operation is not reached at
    // all, so there is nothing for the invalid value to reach.
    const runMany = vi.fn<(urls: readonly string[]) => Promise<readonly FetchItemOutcome[]>>(
      async (urls) => urls.map((url) => ({ ok: true as const, url, response: { text: "" } })),
    );
    const meta: ProviderDefinition = {
      name: "sanitized",
      label: "Sanitized",
      fetch: { maxBatch: 1, runMany },
      connection: { baseUrl: { required: false, env: ["SANITIZED_URL"] } },
    };
    catalog = await loadProviderModules({ builtin: [meta] });

    // A fetch slot on a fetch-capable provider refuses the invalid URL...
    expect(() =>
      prepareProvider(
        catalog,
        { baseUrls: { sanitized: "not a url" } },
        {
          tool: "fetch",
          bound: "sanitized",
        },
      ),
    ).toThrow('Provider "sanitized" needs a valid http(s) base URL.');
    expect(runMany).not.toHaveBeenCalled();
  });

  it("passes the resolved self-hosted base URL to the operation", async () => {
    process.env.SEARXNG_URL = "http://searx.test:8080";
    const sent = stub(
      () => true,
      () => HttpResponse.json({ results: [] }),
    );
    const prepared = prepareProvider(catalog, {}, { tool: "search", bound: "searxng" });
    await prepared.operation.run(
      "q",
      createSearchCallContext({
        maxResults: 5,
        creds: prepared.creds,
        runtime: prepared.runtime,
      }),
    );

    // The request is the observable face: the resolved URL is where the
    // operation actually went, independent of any private field it keeps.
    expect(new URL(sent[0].url).host).toBe("searx.test:8080");
  });

  it("resolves credentials from the supplied env and carries configured headers", () => {
    const prepared = prepareProvider(
      catalog,
      {
        apiKeys: { brave: "cfg-key" },
        headers: {
          brave: {
            api: { "X-Api": "api-value" },
            target: { "https://example.com": { "X-Target": "target-value" } },
          },
        },
      },
      {
        tool: "search",
        bound: "brave",
        env: { BRAVE_SEARCH_API_KEY: "env-key" },
      },
    );

    expect(prepared.creds).toEqual({
      apiKey: "env-key",
      baseUrl: undefined,
      headers: {
        api: { "X-Api": "api-value" },
        target: { "https://example.com": { "X-Target": "target-value" } },
      },
    });
  });
});

describe("providerStatus", () => {
  it("reports the resolved key and its source per provider", () => {
    process.env.TAVILY_API_KEY = "env-t";
    const { providers } = providerStatus(catalog, { apiKeys: { exa: "cfg-e" } });

    expect(providers.find((row) => row.definition.name === "tavily")?.apiKey).toEqual({
      value: "env-t",
      source: "env",
      envVar: "TAVILY_API_KEY",
    });
    expect(providers.find((row) => row.definition.name === "exa")?.apiKey).toEqual({
      value: "cfg-e",
      source: "config",
    });
    expect(providers.find((row) => row.definition.name === "brave")?.apiKey).toEqual({
      source: "unset",
    });
  });

  it("reports a split provider's missing fields in declaration order", () => {
    const config: WebToolsConfig = {
      baseUrls: { jina: { search: "not a url", fetch: "not a url" } },
    };
    const jina = providerStatus(catalog, config).providers.find(
      (row) => row.definition.name === "jina",
    );
    // The key is declared once, so it leads; each capability then contributes
    // its own base URL, in tool order.
    expect(jina?.readinessAll.missing).toEqual([
      { field: "apiKey", env: ["JINA_API_KEY"] },
      { field: "baseUrl", tool: "search", env: ["JINA_SEARCH_URL"], problem: "invalidUrl" },
      { field: "baseUrl", tool: "fetch", env: ["JINA_READER_URL"], problem: "invalidUrl" },
    ]);
  });

  it("reports a shorthand provider's single base URL without a capability", () => {
    const { providers } = providerStatus(catalog, { baseUrls: { searxng: "not a url" } });
    expect(
      providers.find((row) => row.definition.name === "searxng")?.readinessAll.missing,
    ).toEqual([{ field: "baseUrl", env: ["SEARXNG_URL"], problem: "invalidUrl" }]);
  });

  it("reports every resolved slot, including the defaults and the disabled state", () => {
    const { scope } = providerStatus(catalog, { provider: { fetch: "exa" } });
    expect(scope).toEqual({
      search: {
        kind: "provider",
        provider: { name: "duckduckgo", source: "default" },
      },
      fetch: { kind: "provider", provider: { name: "exa", source: "config" } },
      // An answer spends a model call, so it is off until the config names one.
      answer: { kind: "disabled", reason: "unset" },
    });
    const disabled = providerStatus(catalog, {
      provider: { search: null, fetch: null, answer: null },
    });
    expect([
      disabled.scope.search.kind,
      disabled.scope.fetch.kind,
      disabled.scope.answer.kind,
    ]).toEqual(["disabled", "disabled", "disabled"]);
  });

  it("resolves the answer slot only when the config names one", () => {
    const shared = providerStatus(catalog, { provider: "grok" });
    expect(shared.scope.answer).toEqual({ kind: "disabled", reason: "unset" });
    const named = providerStatus(catalog, { provider: { answer: "grok" } });
    expect(named.scope.answer).toEqual({
      kind: "provider",
      provider: { name: "grok", source: "config" },
    });
    const cannot = providerStatus(catalog, { provider: { answer: "brave" } });
    expect(cannot.scope.answer).toEqual({
      kind: "invalid",
      problem: 'Provider "brave" cannot answer',
    });
  });

  it("reports one row per provider that declares a connection or options, with its base URL source", () => {
    process.env.OLLAMA_HOST = "http://ollama.test";
    const { providers } = providerStatus(catalog, {});
    expect(providers.map((row) => row.definition.name)).toEqual([
      "brave",
      "mwmbl",
      "tavily",
      "serper",
      "exa",
      "youcom",
      "jina",
      "firecrawl",
      "fastcrw",
      "perplexity",
      "kagi",
      "parallel",
      "linkup",
      "searxng",
      "ollama",
      "deepseek",
      "kimi",
      "zai",
      "baidu",
      "doubao",
      "minimax",
      "grok",
      "gemini",
    ]);
    expect(providers.find((row) => row.definition.name === "searxng")?.baseUrls).toEqual([
      { value: { value: SEARXNG_DEFAULT_URL, source: "default" } },
    ]);
    expect(providers.find((row) => row.definition.name === "ollama")?.baseUrls).toEqual([
      { value: { value: "http://ollama.test", source: "env", envVar: "OLLAMA_HOST" } },
    ]);
    // Jina splits its URLs by capability, so each baseUrl entry names the capability it serves.
    expect(providers.find((row) => row.definition.name === "jina")?.baseUrls).toEqual([
      { tool: "search", value: { value: JINA_DEFAULT_SEARCH_URL, source: "default" } },
      { tool: "fetch", value: { value: JINA_DEFAULT_READER_URL, source: "default" } },
    ]);
  });

  it("reports declared provider options and their source", () => {
    const configured = providerStatus(catalog, {
      options: { grok: { model: "grok-config-model" } },
    });
    expect(configured.providers.find((row) => row.definition.name === "grok")?.options).toEqual([
      {
        name: "model",
        value: { value: "grok-config-model", source: "config" },
      },
    ]);

    process.env.XAI_ANSWER_MODEL = "grok-env-model";
    const fromEnv = providerStatus(catalog, {});
    expect(fromEnv.providers.find((row) => row.definition.name === "grok")?.options).toEqual([
      {
        name: "model",
        value: { value: "grok-env-model", source: "env", envVar: "XAI_ANSWER_MODEL" },
      },
    ]);
  });

  it("omits providers that declare nothing and reports what is missing", async () => {
    catalog = await loadProviderModules({ builtin: [...BUILTIN_PROVIDERS, FETCH_ONLY] });
    const { providers } = providerStatus(catalog, {});
    expect(providers.map((row) => row.definition.name)).not.toContain("fetchonly");
    const brave = providers.find((row) => row.definition.name === "brave");
    expect(brave?.readinessAll).toMatchObject({
      ready: false,
      missing: [{ field: "apiKey", env: ["BRAVE_SEARCH_API_KEY"] }],
    });
  });
});
