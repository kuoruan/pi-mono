/**
 * Preparing one provider call: choosing the name, checking readiness once,
 * resolving its connection, and handing the tool the definition operation plus
 * the per-call context inputs it needs.
 */

import { createFetchCallContext } from "#src/catalog/context.ts";
import { findProvider, providerNamesFor } from "#src/catalog/registry.ts";
import type {
  AnswerOperation,
  FetchBatchContext,
  FetchItemOutcome,
  FetchOperation,
  FetchQualityCheck,
  PageFetcher,
  ProviderCatalog,
  ProviderCredentials,
  ProviderDefinition,
  ProviderOptions,
  ProviderRuntime,
  ProviderTool,
  SearchOperation,
} from "#src/catalog/types.ts";
import { isBatchFetchOperation } from "#src/catalog/types.ts";
import {
  missingRequirementMessage,
  providerHeadersFor,
  resolveProvider,
} from "#src/config/provider-resolution.ts";
import { proxySettingsFor } from "#src/config/proxy.ts";
import type { WebToolsConfig } from "#src/config/schema.ts";
import { providerChainOf, type ActiveProvider } from "#src/config/slots.ts";
import type { FetchChainCandidate } from "#src/fetch/engine.ts";
import type { WebboxSession } from "#src/session.ts";

/** The names advertised to the model, plus the provider the tool resolves to. */
export interface VisibleProviderNames {
  active: ActiveProvider;
  names: string[];
}

/** Inputs for selecting the provider names one tool advertises. */
export interface VisibleProviderNamesOptions {
  catalog: ProviderCatalog;
  config: WebToolsConfig;
  active: ActiveProvider;
  tool: ProviderTool;
  env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Lists the providers one tool advertises to the model.
 *
 * @param options - Catalog, config snapshot, active binding and environment.
 * @returns The advertised names and active binding.
 */
export function getVisibleProviderNames(
  options: VisibleProviderNamesOptions,
): VisibleProviderNames {
  const { catalog, config, active, tool, env = process.env } = options;
  const configured = catalog.metas
    .filter(
      (meta) =>
        meta[tool] !== undefined && resolveProvider(meta, config, env).readiness(tool).ready,
    )
    .map((meta) => meta.name);

  const activeIsUsable = catalog.metas.some(
    (meta) => meta.name === active.name && meta[tool] !== undefined,
  );
  const names = configured.filter((name) => name !== active.name);
  if (activeIsUsable) names.unshift(active.name);
  return { active, names };
}

function knownProvider(
  catalog: ProviderCatalog,
  name: string,
  tool: ProviderTool,
): ProviderDefinition {
  const meta = findProvider(catalog, name);
  if (meta?.[tool]) return meta;
  const names = providerNamesFor(catalog, tool);
  throw new Error(`Unknown web_${tool} provider: "${name}". Valid providers: ${names.join(", ")}`);
}

export interface PrepareProviderOptions<T extends ProviderTool = ProviderTool> {
  /** The slot whose capability the provider must have. */
  tool: T;
  /** The provider this tool was registered with. */
  bound?: string;
  /** The per-call `provider` parameter, on any tool. */
  override?: string;
  /** The page fetcher this load lends a provider that fetches pages. */
  pageFetcher?: PageFetcher;
  /** Environment view used to resolve declared credentials. */
  env?: Readonly<Record<string, string | undefined>>;
}

interface PreparedBase {
  providerName: string;
  definition: ProviderDefinition;
  creds: ProviderCredentials;
  runtime: ProviderRuntime;
  options: ProviderOptions;
}

export interface PreparedSearchProvider extends PreparedBase {
  operation: SearchOperation;
}

/** Inputs for wrapping a fetch operation as an engine candidate. */
export interface NormalizeFetchOptions {
  name: string;
  creds?: ProviderCredentials;
  runtime?: ProviderRuntime;
  optionsValues?: ProviderOptions;
}

/** A fetch operation with per-call context construction applied. */
export interface NormalizedFetchProvider extends FetchChainCandidate {
  quality?: FetchQualityCheck;
}

/**
 * Wraps a provider's fetch operation into the engine's normalized candidate.
 *
 * A single-URL operation is run once per URL inside one chunk; a thrown call
 * rejects the whole chunk, matching batch operation failure semantics.
 *
 * @param operation - The provider's fetch operation.
 * @param options - The provider name, credentials and runtime to bind.
 * @returns The normalized fetch candidate.
 */
export function normalizeFetchCandidate(
  operation: FetchOperation,
  options: NormalizeFetchOptions,
): NormalizedFetchProvider {
  const { name, creds = {}, runtime = {}, optionsValues } = options;
  const contextFor = (context: FetchBatchContext) =>
    createFetchCallContext({
      creds,
      runtime,
      optionsValues,
      format: context.format,
      signal: context.signal,
    });

  if (isBatchFetchOperation(operation)) {
    return {
      name,
      maxBatch: operation.maxBatch,
      quality: operation.quality,
      runMany: (urls, context) => operation.runMany(urls, contextFor(context)),
    };
  }
  return {
    name,
    maxBatch: 1,
    quality: operation.quality,
    runMany: async (urls, context): Promise<readonly FetchItemOutcome[]> => {
      const callContext = contextFor(context);
      return Promise.all(
        urls.map(async (url): Promise<FetchItemOutcome> => ({
          ok: true,
          url,
          response: await operation.run(url, context.format, callContext),
        })),
      );
    },
  };
}

export interface PreparedFetchProvider extends PreparedBase {
  operation: FetchOperation;
  maxBatch: number;
  quality?: FetchQualityCheck;
  runMany: (
    urls: readonly string[],
    context: FetchBatchContext,
  ) => Promise<readonly FetchItemOutcome[]>;
}

export interface PreparedAnswerProvider extends PreparedBase {
  operation: AnswerOperation;
}

export type PreparedProvider =
  | PreparedSearchProvider
  | PreparedFetchProvider
  | PreparedAnswerProvider;

export interface PreparedProviderByTool {
  search: PreparedSearchProvider;
  fetch: PreparedFetchProvider;
  answer: PreparedAnswerProvider;
}

function resolveProviderMeta(
  catalog: ProviderCatalog,
  tool: ProviderTool,
  options: PrepareProviderOptions,
): ProviderDefinition {
  if (options.override !== undefined) {
    return knownProvider(catalog, options.override, tool);
  }
  if (options.bound === undefined) {
    throw new Error(`No ${tool} provider is bound to this tool.`);
  }
  const meta = findProvider(catalog, options.bound);
  if (!meta) throw new Error(`Unknown provider: "${options.bound}"`);
  if (!meta[tool]) throw new Error(`Provider "${options.bound}" cannot ${tool}`);
  return meta;
}

function resolveCallBase(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  tool: ProviderTool,
  options: PrepareProviderOptions,
): PreparedBase {
  const definition = resolveProviderMeta(catalog, tool, options);
  const providerName = definition.name;
  const { pageFetcher, env = process.env } = options;
  const snapshot = resolveProvider(definition, config, env);
  const connection = snapshot.connection(tool);
  const readiness = snapshot.readiness(tool);
  if (!readiness.ready) {
    throw new Error(missingRequirementMessage(providerName, readiness.missing));
  }
  return {
    providerName,
    definition,
    creds: {
      apiKey: connection.apiKey.value,
      baseUrl: connection.baseUrl.problem ? undefined : connection.baseUrl.value,
      headers: providerHeadersFor(snapshot),
    },
    runtime: {
      pageFetcher,
      proxy: proxySettingsFor(config).api,
    },
    options: snapshot.optionsValues,
  };
}

function prepareSearchProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: PrepareProviderOptions,
): PreparedSearchProvider {
  const base = resolveCallBase(catalog, config, "search", options);
  const operation = base.definition.search;
  if (!operation) throw new Error(`Provider "${base.providerName}" cannot search`);
  return { ...base, operation };
}

function prepareFetchProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: PrepareProviderOptions,
): PreparedFetchProvider {
  const base = resolveCallBase(catalog, config, "fetch", options);
  const operation = base.definition.fetch;
  if (!operation) throw new Error(`Provider "${base.providerName}" cannot fetch`);
  const normalized = normalizeFetchCandidate(operation, {
    name: base.providerName,
    creds: base.creds,
    runtime: base.runtime,
    optionsValues: base.options,
  });
  return {
    ...base,
    operation,
    maxBatch: normalized.maxBatch,
    ...(normalized.quality ? { quality: normalized.quality } : {}),
    runMany: normalized.runMany,
  };
}

function prepareAnswerProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: PrepareProviderOptions,
): PreparedAnswerProvider {
  const base = resolveCallBase(catalog, config, "answer", options);
  const operation = base.definition.answer;
  if (!operation) throw new Error(`Provider "${base.providerName}" cannot answer`);
  return { ...base, operation };
}

export function prepareProvider<T extends ProviderTool>(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: PrepareProviderOptions<T>,
): PreparedProviderByTool[T];
export function prepareProvider(
  catalog: ProviderCatalog,
  config: WebToolsConfig,
  options: PrepareProviderOptions,
): PreparedProvider {
  if (options.tool === "search") return prepareSearchProvider(catalog, config, options);
  if (options.tool === "fetch") return prepareFetchProvider(catalog, config, options);
  return prepareAnswerProvider(catalog, config, options);
}

/** The search chain chosen for one call, with its config snapshot. */
export interface SearchChainResolution {
  callConfig: WebToolsConfig;
  primary: PreparedSearchProvider;
  providerName: string;
  chainNames: string[];
  hasFallback: boolean;
  /** Prepares a fallback stage using the call's config snapshot. */
  prepare(name: string): PreparedSearchProvider;
}

/** The fetch chain chosen for one call, with its config snapshot. */
export interface FetchChainResolution {
  callConfig: WebToolsConfig;
  chain: readonly (() => FetchChainCandidate)[];
}

/** Options for resolving one call's provider or chain. */
export interface ResolveProviderOptions {
  override?: string;
}

function selectionOptions(
  bound: ActiveProvider | undefined,
  override: string | undefined,
): Pick<PrepareProviderOptions, "bound" | "override"> {
  return {
    ...(bound ? { bound: bound.name } : {}),
    ...(override !== undefined ? { override } : {}),
  };
}

/**
 * A tool's live view of provider preparation.
 *
 * Immutable services are captured for the load; bindings come from the live
 * session state on each call, and config is read once per call.
 */
export class ProviderCaller {
  constructor(private readonly session: WebboxSession) {}

  /**
   * The loaded provider catalog.
   *
   * @returns The catalog fixed for this load.
   */
  get catalog(): ProviderCatalog {
    return this.session.catalog;
  }

  /**
   * The environment used for credential resolution.
   *
   * @returns The load's environment view.
   */
  get env(): Readonly<Record<string, string | undefined>> {
    return this.session.env;
  }

  /**
   * The load's page fetcher.
   *
   * @returns The fetcher lent to providers.
   */
  get pageFetcher(): PageFetcher {
    return this.session.pageFetcher;
  }

  /**
   * The load's interceptor chain.
   *
   * @returns The chain fixed for this load.
   */
  get interceptors() {
    return this.session.interceptors;
  }

  /**
   * The load's persistent content cache.
   *
   * @returns The cache, or null when disabled.
   */
  get contentCache() {
    return this.session.contentCache;
  }

  /**
   * The binding currently active for one tool.
   *
   * @param tool - The tool whose binding to read.
   * @returns The bound provider, or undefined when disabled.
   */
  bound(tool: ProviderTool): ActiveProvider | undefined {
    return this.session.providers[tool];
  }

  /**
   * Reads the current config once for this call.
   *
   * @returns The parsed config on disk.
   */
  readConfig(): WebToolsConfig {
    return this.session.store.read();
  }

  /**
   * The model-visible provider names for one tool, from the current config.
   *
   * @param tool - The tool being registered.
   * @param active - Its bound provider binding.
   * @param config - The config snapshot already read for this registration.
   * @returns The advertised names and active binding.
   */
  visibleProviders(
    tool: ProviderTool,
    active: ActiveProvider,
    config: WebToolsConfig = this.readConfig(),
  ): VisibleProviderNames {
    return getVisibleProviderNames({
      catalog: this.catalog,
      config,
      active,
      tool,
      env: this.env,
    });
  }

  /**
   * Resolves the search chain for one call from the current state.
   *
   * @param options - Optional per-call provider override.
   * @returns The prepared chain and its config snapshot.
   */
  resolveSearchChain(options: ResolveProviderOptions = {}): SearchChainResolution {
    const callConfig = this.readConfig();
    const live = this.bound("search");
    const primary = prepareProvider(this.catalog, callConfig, {
      tool: "search",
      ...selectionOptions(live, options.override),
      env: this.env,
    });
    const providerName = primary.providerName;
    const chainNames =
      options.override !== undefined
        ? [providerName]
        : [providerName, ...providerChainOf(live).slice(1)];
    return {
      callConfig,
      primary,
      providerName,
      chainNames,
      hasFallback: chainNames.length > 1,
      prepare: (name) =>
        name === providerName
          ? primary
          : prepareProvider(this.catalog, callConfig, {
              tool: "search",
              override: name,
              env: this.env,
            }),
    };
  }

  /**
   * Resolves the lazy fetch chain for one call from the current state.
   *
   * @param options - Optional per-call provider override.
   * @returns The lazy chain and its config snapshot.
   */
  resolveFetchChain(options: ResolveProviderOptions = {}): FetchChainResolution {
    const callConfig = this.readConfig();
    const live = this.bound("fetch");
    const names = options.override !== undefined ? [options.override] : providerChainOf(live);
    const chain = names.map((name, index) => () => {
      const selection =
        index === 0 && options.override === undefined
          ? selectionOptions(live, undefined)
          : { override: name };
      const prepared = prepareProvider(this.catalog, callConfig, {
        tool: "fetch",
        ...selection,
        pageFetcher: this.pageFetcher,
        env: this.env,
      });
      return {
        name: prepared.providerName,
        maxBatch: prepared.maxBatch,
        ...(prepared.quality ? { quality: prepared.quality } : {}),
        runMany: prepared.runMany,
      };
    });
    return { callConfig, chain };
  }

  /**
   * Prepares the answer provider for one call from the current state.
   *
   * @param options - Optional per-call provider override.
   * @returns The prepared answer provider.
   */
  prepareAnswer(options: ResolveProviderOptions = {}): PreparedAnswerProvider {
    const callConfig = this.readConfig();
    return prepareProvider(this.catalog, callConfig, {
      tool: "answer",
      ...selectionOptions(this.bound("answer"), options.override),
      env: this.env,
    });
  }
}
