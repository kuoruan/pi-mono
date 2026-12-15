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

/**
 * What a grounded answer call returns: the synthesized text and the sources it
 * cites. There is no snippet — the vendor returns an answer, not result rows.
 */
export interface AnswerResponse {
  answer: string;
  citations: AnswerCitation[];
}

/**
 * What an answer call passes, apart from the query. There is no result count:
 * how many sources an answer cites is the vendor's decision, not the caller's.
 */
export interface AnswerContext {
  /** Cancellation from the tool call. */
  signal?: AbortSignal;
}

export interface FetchResponse {
  text: string;
  title?: string;
  contentType?: string;
  contentLength?: number;
  originalContentType?: string;
  pageCount?: number;
  finalUrl?: string;
}

// What the registry hands to `create`: the resolved key, the base URL for
// self-hosted providers, and the configured request headers. All optional — an
// unconfigured provider is still constructible, and the caller reports a
// missing requirement before it runs.
export interface ProviderCredentials {
  apiKey?: string;
  /**
   * The base URL resolved for the capability being built. An adapter instance
   * serves one call of one capability, so this is the only endpoint it needs.
   */
  baseUrl?: string;
  headers?: ProviderHeaders;
}

/**
 * The request headers configured for one provider, split by where they go.
 *
 * The split is the safety rule: what authenticates against a vendor's API must
 * never travel to the page a model asked this extension to read.
 */
export interface ProviderHeaders {
  /** Sent with this provider's own API requests. */
  api: Readonly<Record<string, string>>;
  /** Keyed by origin, or by `"*"` for every origin: sent when fetching the target. */
  target: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

// What a provider needs from the user, declared once. The resolver, the picker,
// `/webbox status` and the pre-call check all read this declaration; an absent field
// means "this provider does not use it" — nothing is prompted for, nothing is
// injected, nothing is reported as missing.
export interface ApiKeyDeclaration {
  /** Whether the provider cannot work without a key. */
  required: boolean;
  /** Environment variables read in order; the first non-blank one wins. */
  env?: readonly string[];
}

/**
 * The capabilities a provider can serve. Each has its own slot, its own tool,
 * and its own scope for a declared base URL.
 */
export type ProviderTool = "search" | "fetch" | "answer";

export interface BaseUrlDeclaration {
  /** Whether the provider cannot work without a base URL. */
  required: boolean;
  /** Environment variables read in order; the first non-blank one wins. */
  env?: readonly string[];
  /** The URL assumed when neither the environment nor the config supplies one. */
  default?: string;
}

/**
 * A base URL per capability, for a provider whose endpoints are separate
 * instances. A capability left out declares no URL of its own — its endpoint is
 * the vendor's, fixed in the adapter.
 */
export interface BaseUrlsByCapability {
  search?: BaseUrlDeclaration;
  fetch?: BaseUrlDeclaration;
  answer?: BaseUrlDeclaration;
}

/**
 * One declaration for every capability, or one each. The single-object form is
 * the shorthand: whatever it declares is used by search, fetch and answer alike.
 */
export type BaseUrlSpec = BaseUrlDeclaration | BaseUrlsByCapability;

export interface ProviderConnection {
  apiKey?: ApiKeyDeclaration;
  baseUrl?: BaseUrlSpec;
}

// Metadata every provider declares, built-in or user-authored.
export interface ProviderModuleMeta {
  readonly name: string;
  readonly label: string;
  readonly connection?: ProviderConnection;
  /** Search filter fields this provider can honour. */
  readonly searchFeatures?: SearchFeatures;
}

/**
 * What a search call passes, apart from the query: shared by the built-in
 * adapters and the user modules. User modules receive a context that extends
 * this one with host-resolved dependencies.
 */
/** How recent search results should be. */
export type SearchRecency = "day" | "week" | "month" | "year";

/** Normalised search options a provider may support. */
export interface SearchOptions {
  /** Limit results by recency. */
  recency?: SearchRecency;
  /** Keep only results from these domains. */
  includeDomains?: readonly string[];
  /** Remove results from these domains. */
  excludeDomains?: readonly string[];
}

/**
 * Filter options one provider actually supports. Absent fields mean the
 * provider cannot honour that option and a call requesting it is refused
 * before any request goes out.
 */
export interface SearchFeatures {
  recency?: boolean;
  includeDomains?: boolean;
  excludeDomains?: boolean;
}

export interface SearchContext extends SearchOptions {
  /** How many results the tool asked for. */
  maxResults: number;
  /** Cancellation from the tool call. */
  signal?: AbortSignal;
}

/**
 * What a fetch call passes, apart from the URL and the `format`: shared by
 * the built-in adapters and the user modules. User modules receive a context
 * that extends this one with host-resolved dependencies.
 */
export interface FetchContext {
  /** Cancellation from the tool call. */
  signal?: AbortSignal;
}

/**
 * How a fetch call wants the body represented. A vendor that cannot produce the
 * requested one answers with what it has, and `FetchResponse.contentType` says
 * which.
 */
export type FetchFormat = "text" | "markdown" | "raw";

export interface SearchProvider {
  readonly name: string;
  readonly label: string;
  /**
   * Issues the provider's search request.
   *
   * @param query - The search query.
   * @param context - The call parameters (result count, cancellation).
   * @returns The normalised results.
   */
  search(query: string, context: SearchContext): Promise<SearchResponse>;
}

export interface FetchProvider {
  readonly name: string;
  readonly label: string;
  /**
   * Fetches a URL through the provider's own endpoint.
   *
   * @param url - The URL to fetch.
   * @param format - How the caller wants the body represented (the vendor decides).
   * @param context - The call parameters (cancellation).
   * @returns The extracted content.
   */
  fetch(url: string, format: FetchFormat, context: FetchContext): Promise<FetchResponse>;
}

/**
 * A provider that answers a question from live web results. Its output is the
 * vendor's synthesized text plus the sources it cites, which is why it is not a
 * `SearchProvider`: there are no result rows to normalise.
 */
export interface AnswerProvider {
  readonly name: string;
  readonly label: string;
  /**
   * Answers the query through the provider's own endpoint.
   *
   * @param query - The question to answer, as one self-contained sentence.
   * @param context - The call parameters (cancellation).
   * @returns The answer text and the sources it cites.
   */
  answer(query: string, context: AnswerContext): Promise<AnswerResponse>;
}

export type FullProvider = SearchProvider & FetchProvider;

// What `create` may hand back: a search-only, fetch-only or answer-only adapter.
// The caller narrows on the capability it needs; a full provider is a
// `SearchProvider` that also satisfies `FetchProvider`.
export type ProviderAdapter = SearchProvider | FetchProvider | AnswerProvider;

/**
 * What a user module's `search` receives, on top of `SearchContext`: the
 * credentials this call resolved. Resolved per call rather than read by the
 * module so one module cannot disagree with `/webbox status` about where a key came
 * from. A module that needs to call its own API uses `globalThis.fetch` and
 * passes `context.signal` — the extension injects no HTTP client of its own,
 * because a wrapper would add no policy the module could not apply itself.
 */
export interface CustomSearchContext extends SearchContext {
  /** This call's credentials, in their documented form. */
  creds: ProviderCredentials;
}

/** What a module may override when it delegates a page fetch. */
export interface FetchPageOptions {
  /** The URL to fetch. Defaults to the call's own. */
  url?: string;
  /** How to represent the body. Defaults to the call's own `format`. */
  format?: FetchFormat;
  /**
   * Extra headers for this one request, over the `target` headers configured
   * for the provider. A name that cannot be sent throws rather than being
   * dropped: this is code, not a hand-edited file.
   */
  headers?: Readonly<Record<string, string>>;
}

/**
 * What a user module's `fetch` receives, on top of `FetchContext`: this call's
 * credentials and the way to delegate to the page pipeline.
 */
export interface CustomFetchContext extends FetchContext {
  /** This call's credentials, in their documented form. */
  creds: ProviderCredentials;
  /**
   * Fetches a page through the built-in `http` provider's implementation: the
   * same guarded HTTP pipeline and conversion, so a module can add logic around
   * it instead of reimplementing HTTP, redirect handling and extraction.
   *
   * Cancellation is the call's `signal`; the URL, the format and extra headers
   * may be given per call and default to this call's own. The headers it sends
   * are the provider's configured `target` ones for each hop's origin, plus
   * whatever this module passes — never the provider's `api` ones, so
   * delegating cannot carry a module's credential to a page. Calling it issues
   * a request, so a module that does not need the page must not call it.
   *
   * @param options - The URL, format and headers to use for this request.
   * @returns The extracted content.
   * @throws Error for a header this request cannot carry.
   */
  fetchPage(options?: FetchPageOptions): Promise<FetchResponse>;
}

/**
 * What a module's `answer` receives, on top of `AnswerContext`: the credentials
 * this call resolved, in the same form a module's `search` and `fetch` get them.
 */
export interface CustomAnswerContext extends AnswerContext {
  /** This call's credentials, in their documented form. */
  creds: ProviderCredentials;
}

export interface SearchCapableProvider extends ProviderModuleMeta {
  /**
   * Runs a search through this provider.
   *
   * @param query - The search query.
   * @param context - The call parameters plus this call's credentials.
   * @returns The normalised results.
   */
  search(query: string, context: CustomSearchContext): Promise<SearchResponse>;
  fetch?(url: string, format: FetchFormat, context: CustomFetchContext): Promise<FetchResponse>;
  answer?(query: string, context: CustomAnswerContext): Promise<AnswerResponse>;
}

export interface FetchCapableProvider extends ProviderModuleMeta {
  /**
   * Fetches a URL through this provider's own endpoint.
   *
   * @param url - The URL to fetch.
   * @param format - How the caller wants the body represented.
   * @param context - The call parameters plus this call's credentials.
   * @returns The extracted content.
   */
  fetch(url: string, format: FetchFormat, context: CustomFetchContext): Promise<FetchResponse>;
  search?(query: string, context: CustomSearchContext): Promise<SearchResponse>;
  answer?(query: string, context: CustomAnswerContext): Promise<AnswerResponse>;
}

/**
 * A module that answers a question from live web results. The module calls its
 * own endpoint and returns the synthesized text with the sources it cites; the
 * tool reports it as an answer, not as result rows.
 */
export interface AnswerCapableProvider extends ProviderModuleMeta {
  /**
   * Answers the query through this provider's own endpoint.
   *
   * @param query - The question to answer, as one self-contained sentence.
   * @param context - The call parameters plus this call's credentials.
   * @returns The answer text and the sources it cites.
   */
  answer(query: string, context: CustomAnswerContext): Promise<AnswerResponse>;
  search?(query: string, context: CustomSearchContext): Promise<SearchResponse>;
  fetch?(url: string, format: FetchFormat, context: CustomFetchContext): Promise<FetchResponse>;
}

// The shape a module under `<agent-dir>/webbox/providers/` default-exports. It
// implements capabilities, not roles: a union rather than one object with
// optional methods, so "at least one capability" is a type error to break, the
// same rule `validateProviderModule` enforces for JavaScript modules. Other
// methods are optional on each variant, so one module can serve several.
export type CustomProvider = SearchCapableProvider | FetchCapableProvider | AnswerCapableProvider;

/**
 * Types a provider module's default export. Identity at runtime — the value is
 * the object written in the module; this only lets an editor check it.
 *
 * @param provider - The provider object.
 * @returns The same object.
 */
export function defineProvider<T extends CustomProvider>(provider: T): T {
  return provider;
}

/** What a page fetch may add to the request it makes. */
export interface PageRequestOptions {
  /** Cancellation from the tool call. */
  signal?: AbortSignal;
  /**
   * The configured headers for one origin. Called per hop with that hop's
   * origin, so a redirect can only receive what was configured for where it
   * lands.
   */
  headersFor?: (origin: string) => Readonly<Record<string, string>>;
}

/** A page fetcher: the guarded HTTP pipeline and conversion, bound to its network ports. */
export interface PageFetcher {
  /**
   * Fetches one URL over HTTP and turns the body into the requested format.
   *
   * @param url - The URL to fetch.
   * @param format - How the caller wants the body represented.
   * @param options - Cancellation, and the headers each hop may add.
   * @returns The fetched text as a `FetchResponse`.
   */
  fetch(url: string, format: FetchFormat, options?: PageRequestOptions): Promise<FetchResponse>;
}

/** A provider module that was skipped, and why. */
export interface ProviderDiagnostic {
  file: string;
  reason: string;
}

/** The providers a session may pick from, plus what loading them skipped. */
export interface ProviderCatalog {
  readonly metas: readonly ProviderMeta[];
  readonly diagnostics: readonly ProviderDiagnostic[];
}

/**
 * Which requests a provider can run. `answer` is optional because most providers
 * do not answer: absent means "no", so a provider that only searches keeps
 * declaring the same fields.
 */
export interface ProviderCapability {
  readonly search: boolean;
  readonly fetch: boolean;
  readonly answer?: boolean;
}

/** What one load lends every adapter it builds; nothing here is provider-specific. */
export interface ProviderRuntime {
  /** The page fetcher this load lends a provider that fetches pages. */
  pageFetcher?: PageFetcher;
  /** How this load reaches a provider's own endpoint. Absent means `direct`. */
  proxy?: ProxySetting;
}

// Declared alongside each provider's class. `capabilities` is what slot
// resolution reads — choosing a provider must not depend on building one or on
// whether its credentials happen to resolve. `create` is the only thing that
// knows how to build the adapter.
export interface ProviderMeta extends ProviderModuleMeta {
  readonly capabilities: ProviderCapability;
  /**
   * Builds the adapter for one call of one capability.
   *
   * `creds.baseUrl` is the endpoint of *that* capability, so the returned
   * adapter is only ever called for it. A provider whose capabilities use
   * different hosts is built once per capability used, and nothing may cache
   * one instance and call another capability's method on it.
   *
   * @param creds - The API key and base URL resolved for this provider, for the
   *   capability being built.
   * @param runtime - What the load lends the adapter: the page fetcher, if it
   *   fetches pages, and the `proxy.api` setting it reaches its endpoint with.
   * @returns The adapter, typed by the capability it implements.
   */
  create(creds: ProviderCredentials, runtime?: ProviderRuntime): ProviderAdapter;
}
