/**
 * Turning a validated user module into what the catalog and the tools use: the
 * catalog entry, the adapter, and the check its response has to pass.
 *
 * Everything here reads one `LoadedProvider` snapshot, so nothing re-reads the
 * module; loading, validation and the per-file error boundary are in
 * `catalog/custom.ts`.
 */

import type {
  AnswerContext,
  AnswerProvider,
  AnswerResponse,
  CustomAnswerContext,
  CustomFetchContext,
  CustomSearchContext,
  FetchContext,
  FetchFormat,
  FetchPageOptions,
  FetchProvider,
  FetchResponse,
  PageFetcher,
  ProviderAdapter,
  ProviderConnection,
  ProviderCredentials,
  ProviderHeaders,
  ProviderMeta,
  ProviderModuleMeta,
  SearchContext,
  SearchFeatures,
  SearchProvider,
  SearchResponse,
} from "#src/catalog/types.ts";
import { systemPageFetcher } from "#src/fetch/page.ts";
import { targetHeadersFor, isValidHeader, mergeHeaders } from "#src/support/headers.ts";
import { originOf } from "#src/support/url.ts";

// The one read of a module's export, taken while the per-file error boundary is
// still open. Deduplication, the catalog and every adapter build work from this
// snapshot, so a getter that throws on a second read cannot fail assembly.
export type ModuleSearch = (query: string, context: CustomSearchContext) => Promise<SearchResponse>;
export type ModuleFetch = (
  url: string,
  format: FetchFormat,
  context: CustomFetchContext,
) => Promise<FetchResponse>;
export type ModuleAnswer = (query: string, context: CustomAnswerContext) => Promise<AnswerResponse>;

/**
 * Which capabilities a snapshot has. Optional callbacks rather than a union of
 * every combination: `validateProviderModule` refuses a module with none, and
 * each capability is built independently, so an absent one means only that the
 * adapter will not carry it.
 */
export interface LoadedCapabilities {
  search?: ModuleSearch;
  fetch?: ModuleFetch;
  answer?: ModuleAnswer;
}

export type LoadedProvider = {
  name: string;
  label: string;
  connection?: ProviderConnection;
  searchFeatures?: SearchFeatures;
} & LoadedCapabilities;

/**
 * The catalog entry for one module: its snapshot's metadata, and a `create`
 * that hands each call this module's capabilities with the resolved credentials.
 *
 * @param custom - The module's snapshot.
 * @returns The catalog entry.
 */
export function providerMetaFor(custom: LoadedProvider): ProviderMeta {
  return {
    name: custom.name,
    label: custom.label,
    // Read from the snapshot, not from a built adapter: choosing a provider must
    // not depend on credentials resolving.
    capabilities: {
      search: custom.search !== undefined,
      fetch: custom.fetch !== undefined,
      answer: custom.answer !== undefined,
    },
    ...(custom.connection ? { connection: custom.connection } : {}),
    ...(custom.searchFeatures ? { searchFeatures: custom.searchFeatures } : {}),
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
    const asked = originOf(target);
    return fetcher.fetch(target, options?.format ?? format, {
      signal,
      headersFor: (origin) =>
        mergeHeaders(configuredFor(origin), origin === asked ? extra : undefined),
    });
  };
}

/**
 * Wraps a module's capabilities in the adapter interface the tools and
 * `fetchUrlContent` speak. It adds what the host owes the module — this call's
 * credentials, and a `fetchPage` bound to the call — and checks the shape the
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
  const wrapAnswer = (run: ModuleAnswer) => async (query: string, context: AnswerContext) =>
    checkAnswerResponse(custom.name, await run(query, { ...context, creds: resolved }));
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

  // Each capability is added only when the module implements it: callers narrow
  // on the capability they need, so an absent method must be absent from the
  // object rather than a stub that throws. Load validation already refused a
  // module with none, and every present one is wrapped here, so the object
  // matches whatever the module declared — the same load-time trust boundary the
  // response checks below sit on. The draft is typed so a wrapper that does not
  // match its capability fails to compile; the "at least one capability" rule is
  // the only one left to load validation, which is what the final assertion
  // states.
  const adapter: ProviderModuleMeta & Partial<SearchProvider & FetchProvider & AnswerProvider> = {
    ...base,
  };
  if (custom.search) adapter.search = wrapSearch(custom.search);
  if (custom.fetch) adapter.fetch = wrapFetch(custom.fetch);
  if (custom.answer) adapter.answer = wrapAnswer(custom.answer);
  return adapter as ProviderAdapter;
}

/**
 * Rejects an answer the tool cannot render.
 *
 * @param providerName - The module that answered, for the message.
 * @param response - What the module returned.
 * @returns The response, unchanged.
 * @throws Error naming the provider and the offending field.
 */
function checkAnswerResponse(providerName: string, response: unknown): AnswerResponse {
  const invalid = (where: string) =>
    new Error(`Provider "${providerName}" returned an invalid answer response (${where})`);
  if (typeof response !== "object" || response === null) throw invalid("expected an object");
  const { answer, citations } = response as Record<string, unknown>;
  if (typeof answer !== "string") throw invalid("answer is not a string");
  if (!Array.isArray(citations)) throw invalid("citations is not an array");
  for (const [index, citation] of citations.entries()) {
    if (typeof citation !== "object" || citation === null) {
      throw invalid(`citations[${index}] is not an object`);
    }
    const { url, title } = citation as Record<string, unknown>;
    if (typeof url !== "string") throw invalid(`citations[${index}].url is not a string`);
    if (title !== undefined && typeof title !== "string") {
      throw invalid(`citations[${index}].title is not a string`);
    }
  }
  return response as AnswerResponse;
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
