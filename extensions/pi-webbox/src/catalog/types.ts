import type { ProxySetting } from "#src/support/proxy.ts";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchResponse {
  results: SearchResult[];
}

/** A source an answer cites: the URL, and its title when the vendor supplies one. */
export interface AnswerCitation {
  url: string;
  /** What the vendor called the source; absent when it only cites the URL. */
  title?: string;
}

/** What a grounded answer call returns: synthesized text plus cited sources. */
export interface AnswerResponse {
  answer: string;
  citations: AnswerCitation[];
}

export interface AnswerContext {
  /** Cancellation from the tool call. */
  signal?: AbortSignal;
}

export interface FetchBinary {
  /** Raw bytes exactly as received. */
  bytes: Uint8Array;
  /** Whitelisted file extension, including the leading dot. */
  extension: string;
}

export interface FetchResponse {
  text: string;
  title?: string;
  contentType?: string;
  contentLength?: number;
  originalContentType?: string;
  pageCount?: number;
  finalUrl?: string;
  /** Set by the local HTTP provider when the body is binary and must be saved as a file. */
  binary?: FetchBinary;
}

// The resolved connection values handed to a provider call.
export interface ProviderCredentials {
  apiKey?: string;
  /** The base URL resolved for the capability being called. */
  baseUrl?: string;
  headers?: ProviderHeaders;
}

/** A header name/value map that is not mutated after construction. */
export type HeaderMap = Readonly<Record<string, string>>;

/**
 * The request headers configured for one provider, split by where they go.
 *
 * The split is the safety rule: what authenticates against a vendor's API must
 * never travel to the page a model asked this extension to read.
 */
export interface ProviderHeaders {
  /** Sent with this provider's own API requests. */
  api: HeaderMap;
  /** Keyed by origin, or by `"*"` for every origin: sent when fetching the target. */
  target: Readonly<Record<string, HeaderMap>>;
}

export interface ApiKeyDeclaration {
  /** Whether the provider cannot work without a key. */
  required: boolean;
  /** Environment variables read in order; the first non-blank one wins. */
  env?: readonly string[];
}

/** One provider-specific value the provider declares and reads from its call context. */
export interface ProviderOptionDeclaration {
  /** Environment variables read in order; the first non-blank one wins. */
  env?: readonly string[];
  /** The value assumed when neither the environment nor the config supplies one. */
  default?: string;
}

/** Resolved provider options, keyed by declared option name. */
export type ProviderOptions = Readonly<Record<string, string>>;

export type ProviderTool = "search" | "fetch" | "answer";

export interface BaseUrlDeclaration {
  /** Whether the provider cannot work without a base URL. */
  required: boolean;
  /** Environment variables read in order; the first non-blank one wins. */
  env?: readonly string[];
  /** The URL assumed when neither the environment nor the config supplies one. */
  default?: string;
}

export interface BaseUrlsByCapability {
  search?: BaseUrlDeclaration;
  fetch?: BaseUrlDeclaration;
  answer?: BaseUrlDeclaration;
}

export type BaseUrlSpec = BaseUrlDeclaration | BaseUrlsByCapability;

export interface ProviderConnection {
  apiKey?: ApiKeyDeclaration;
  baseUrl?: BaseUrlSpec;
}

/**
 * Which configured request-header half a provider reads. Omitted for user
 * modules, whose code is free to read either half itself.
 */
export interface ProviderHeaderUsage {
  api?: boolean;
  target?: boolean;
}

/** How recent search results should be. */
export type SearchRecency = "day" | "week" | "month" | "year";

/** Normalized search filter values a request carries. */
export interface SearchFilters {
  readonly recency?: SearchRecency;
  readonly includeDomains?: readonly string[];
  readonly excludeDomains?: readonly string[];
  readonly language?: string;
  readonly region?: string;
}

export type SearchFilterKey = keyof SearchFilters;

/** Canonical field order shared by policy validation, preflight and docs. */
export const SEARCH_FILTER_KEYS = [
  "recency",
  "includeDomains",
  "excludeDomains",
  "language",
  "region",
] as const satisfies readonly SearchFilterKey[];

export function isSearchFilterKey(value: unknown): value is SearchFilterKey {
  return typeof value === "string" && (SEARCH_FILTER_KEYS as readonly string[]).includes(value);
}

/**
 * Whether a validated filter-key list carries at least one key.
 *
 * @param keys - Filter keys collected or ordered by the host.
 * @returns Whether the list is a non-empty tuple.
 */
export function hasSearchFilterKeys(
  keys: readonly SearchFilterKey[],
): keys is SearchFilterPolicy["supportedKeys"] {
  return keys.length > 0;
}

export interface SearchContext {
  /** The request's normalized filter values; empty when none were supplied. */
  readonly filters: SearchFilters;
  /** How many results the tool asked for. */
  readonly maxResults: number;
  /** Cancellation from the tool call. */
  readonly signal?: AbortSignal;
}

export interface FetchContext {
  /** Cancellation from the tool call. */
  signal?: AbortSignal;
}

export interface FetchBatchContext extends FetchContext {
  /** How the caller wants each body represented. */
  format: FetchFormat;
}

/** How a fetch call wants the body represented. */
export type FetchFormat = "text" | "markdown" | "raw";

export interface FetchItemOutcomeSuccess {
  ok: true;
  /** The exact requested URL this outcome answers. */
  url: string;
  response: FetchResponse;
}

export interface FetchItemOutcomeFailure {
  ok: false;
  /** The exact requested URL this outcome answers. */
  url: string;
  error: unknown;
}

export type FetchItemOutcome = FetchItemOutcomeSuccess | FetchItemOutcomeFailure;

/** What a module may override when it delegates a page fetch. */
export interface FetchPageOptions {
  /** How to represent the body. Defaults to the call's own `format`. */
  format?: FetchFormat;
  /** Extra headers for this one request, over the configured provider `target` headers. */
  headers?: HeaderMap;
}

export type FetchPage = (url: string, options?: FetchPageOptions) => Promise<FetchResponse>;

/** What a page fetch may add to the request it makes. */
export interface PageRequestOptions {
  signal?: AbortSignal;
  headersFor?: (origin: string) => HeaderMap;
}

/** A page fetcher: the guarded HTTP pipeline and conversion, bound to its network ports. */
export interface PageFetcher {
  fetch(url: string, format: FetchFormat, options?: PageRequestOptions): Promise<FetchResponse>;
}

/** What one load lends every provider call; nothing here is provider-specific. */
export interface ProviderRuntime {
  /** The page fetcher this load lends a provider that fetches pages. */
  pageFetcher?: PageFetcher;
  /** How this load reaches a provider's own endpoint. Absent means `direct`. */
  proxy?: ProxySetting;
}

/** Values every provider operation call receives from the runtime. */
export interface ProviderCallContext {
  /** Credentials resolved for this call. */
  creds: ProviderCredentials;
  /** Load-scoped network dependencies. */
  runtime: ProviderRuntime;
  /** Provider options resolved for this call, keyed by declared option name. */
  options: ProviderOptions;
}

export interface SearchCallContext extends SearchContext, ProviderCallContext {}

export interface FetchCallContext extends FetchContext, ProviderCallContext {
  /** Delegates one URL through the guarded page pipeline, with target headers. */
  fetchPage: FetchPage;
}

export interface FetchBatchCallContext extends FetchCallContext, FetchBatchContext {}

export interface AnswerCallContext extends AnswerContext, ProviderCallContext {}

/** A provider's declared search-filter support and private constraints. */
export interface SearchFilterPolicy {
  /** Filter keys the provider can honor; omit the policy when it honors none. */
  readonly supportedKeys: readonly [SearchFilterKey, ...SearchFilterKey[]];
  /** Returns why a filter set is rejected, or undefined when it is allowed. */
  validate?(filters: SearchFilters): string | undefined;
}

export interface SearchOperation {
  /** Search filter support and preflight validation, when any filters are honored. */
  readonly filters?: SearchFilterPolicy;
  run(query: string, context: SearchCallContext): Promise<SearchResponse>;
}

/** Internal quality check run only when a fallback chain is configured. */
export type FetchQualityCheck = (
  response: FetchResponse,
  request: {
    url: string;
    format: FetchFormat;
  },
) => string | undefined;

export interface SingleUrlFetchOperation {
  run(url: string, format: FetchFormat, context: FetchCallContext): Promise<FetchResponse>;
  quality?: FetchQualityCheck;
  readonly maxBatch?: never;
  readonly runMany?: never;
}

export interface BatchFetchOperation {
  /** Maximum URLs accepted in one call; a positive safe integer. */
  readonly maxBatch: number;
  runMany(
    urls: readonly string[],
    context: FetchBatchCallContext,
  ): Promise<readonly FetchItemOutcome[]>;
  quality?: FetchQualityCheck;
  readonly run?: never;
}

export type FetchOperation = SingleUrlFetchOperation | BatchFetchOperation;

export function isBatchFetchOperation(operation: FetchOperation): operation is BatchFetchOperation {
  return "runMany" in operation;
}

export interface AnswerOperation {
  run(query: string, context: AnswerCallContext): Promise<AnswerResponse>;
}

export interface ProviderModuleMeta {
  readonly name: string;
  readonly label: string;
  readonly connection?: ProviderConnection;
  /** Which configured header half this provider reads; omitted means unknown. */
  readonly headers?: ProviderHeaderUsage;
  /** Provider-specific values a call context carries; omitted means none. */
  readonly options?: Readonly<Record<string, ProviderOptionDeclaration>>;
}

/** One definition for built-in and user-authored providers. */
export type ProviderDefinition = ProviderModuleMeta &
  (
    | {
        readonly search: SearchOperation;
        readonly fetch?: FetchOperation;
        readonly answer?: AnswerOperation;
      }
    | {
        readonly search?: SearchOperation;
        readonly fetch: FetchOperation;
        readonly answer?: AnswerOperation;
      }
    | {
        readonly search?: SearchOperation;
        readonly fetch?: FetchOperation;
        readonly answer: AnswerOperation;
      }
  );

/**
 * Types a provider module's default export. Identity at runtime.
 *
 * @param provider - The provider definition.
 * @returns The same definition.
 */
export function defineProvider<T extends ProviderDefinition>(provider: T): T {
  return provider;
}

/** A provider module that was skipped, and why. */
export interface ProviderDiagnostic {
  file: string;
  reason: string;
}

/** The providers a session may pick from, plus what loading them skipped. */
export interface ProviderCatalog {
  readonly metas: readonly ProviderDefinition[];
  readonly diagnostics: readonly ProviderDiagnostic[];
}
