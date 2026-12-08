export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchResponse {
  results: SearchResult[];
}

export interface FetchResponse {
  text: string;
  title?: string;
  contentType?: string;
  contentLength?: number;
}

// What the registry hands to `create`: the resolved key and, for self-hosted
// providers, base URL. Both optional — an unconfigured provider is still
// constructible, and the caller reports a missing requirement before it runs.
export interface ProviderCredentials {
  apiKey?: string;
  baseUrl?: string;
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

export interface BaseUrlDeclaration {
  /** Whether the provider cannot work without a base URL. */
  required: boolean;
  /** Environment variables read in order; the first non-blank one wins. */
  env?: readonly string[];
  /** The URL assumed when neither the environment nor the config supplies one. */
  default?: string;
}

export interface ProviderConnection {
  apiKey?: ApiKeyDeclaration;
  baseUrl?: BaseUrlDeclaration;
}

// Metadata every provider declares, built-in or user-authored.
export interface ProviderModuleMeta {
  readonly name: string;
  readonly label: string;
  readonly connection?: ProviderConnection;
}

/**
 * What a search call passes, apart from the query: shared by the built-in
 * adapters and the user modules. User modules receive a context that extends
 * this one with host-resolved dependencies.
 */
export interface SearchContext {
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

export type FullProvider = SearchProvider & FetchProvider;

// What `create` may hand back: a search-only or fetch-only adapter. The caller
// narrows on the capability it needs (`"fetch" in provider`); a full provider
// is a `SearchProvider` that also satisfies `FetchProvider`.
export type ProviderAdapter = SearchProvider | FetchProvider;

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

/**
 * What a user module's `fetch` receives, on top of `FetchContext`: this call's
 * credentials and the way to delegate the page itself.
 */
export interface CustomFetchContext extends FetchContext {
  /** This call's credentials, in their documented form. */
  creds: ProviderCredentials;
  /**
   * Hands *this call's* URL to the built-in `http` provider's implementation:
   * the same guarded HTTP pipeline and conversion, so a module can add logic around it
   * instead of reimplementing HTTP, redirect handling and extraction.
   *
   * The target is fixed to the call's `url` and cancellation to its `signal`;
   * the argument only overrides `format`. It carries no credentials and cannot
   * be aimed at another URL. Calling it issues a request, so a module that does
   * not need the page must not call it.
   *
   * @param format - Override the call's `format` for this request.
   * @returns The extracted content.
   */
  fetchPage(format?: FetchFormat): Promise<FetchResponse>;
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
}

// The shape a module under `<agent-dir>/webbox/providers/` default-exports. It
// implements capabilities, not roles: a union rather than one object with two
// optional methods, so "at least one capability" is a type error to break, the
// same rule `validateProviderModule` enforces for JavaScript modules.
export type CustomProvider = SearchCapableProvider | FetchCapableProvider;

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

/** A page fetcher: the guarded HTTP pipeline and conversion, bound to its network ports. */
export interface PageFetcher {
  /**
   * Fetches one URL over HTTP and extracts its text.
   *
   * @param url - The URL to fetch.
   * @param format - How the caller wants the body represented.
   * @param signal - Cancellation from the tool call.
   * @returns The fetched text as a `FetchResponse`.
   */
  fetch(url: string, format: FetchFormat, signal?: AbortSignal): Promise<FetchResponse>;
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

/** Which of the two requests a provider can run. */
export interface ProviderCapability {
  readonly search: boolean;
  readonly fetch: boolean;
}

// Declared alongside each provider's class. `capabilities` is what slot
// resolution reads — choosing a provider must not depend on building one or on
// whether its credentials happen to resolve. `create` is the only thing that
// knows how to build the adapter.
export interface ProviderMeta extends ProviderModuleMeta {
  readonly capabilities: ProviderCapability;
  /**
   * Builds the adapter.
   *
   * @param creds - The API key and base URL resolved for this provider.
   * @param pageFetcher - The page fetcher this load lends the provider, if it
   *   fetches pages.
   * @returns The adapter, typed by the capability it implements.
   */
  create(creds: ProviderCredentials, pageFetcher?: PageFetcher): ProviderAdapter;
}
