/**
 * The package's public surface, as a consumer sees it: what `pi-webbox` exports
 * at run time, and which names a custom provider module can write down.
 *
 * A value export is a promise someone imports it; a type export is a promise
 * someone can name it. Both are pinned here, because nothing else in the suite
 * would notice a renamed or dropped member: every other test imports the module
 * that owns the behaviour, not the entry point.
 */

import { describe, expect, it } from "vitest";

import {
  defineProvider,
  type AnswerCallContext,
  type AnswerCitation,
  type AnswerContext,
  type AnswerOperation,
  type AnswerResponse,
  type BatchFetchOperation,
  type FetchBatchCallContext,
  type FetchBatchContext,
  type FetchBinary,
  type FetchCallContext,
  type FetchContext,
  type FetchFormat,
  type FetchItemOutcome,
  type FetchOperation,
  type FetchPage,
  type FetchPageOptions,
  type FetchQualityCheck,
  type FetchResponse,
  type PageFetcher,
  type PageRequestOptions,
  type ProviderCallContext,
  type ProviderConnection,
  type ProviderCredentials,
  type ProviderDefinition,
  type ProviderHeaders,
  type ProviderHeaderUsage,
  type ProviderOptionDeclaration,
  type ProviderOptions,
  type ProviderRuntime,
  type ProxySetting,
  type SearchCallContext,
  type SearchContext,
  type SearchOperation,
  type SearchFilterKey,
  type SearchFilterPolicy,
  type SearchFilters,
  type SearchResponse,
  type SearchResult,
  type SingleUrlFetchOperation,
} from "#root/index.ts";
import * as publicSurface from "#root/index.ts";

const fetchPageDouble: FetchPage = async (url: string) => ({ text: url });
const qualityCheck: FetchQualityCheck = () => undefined;

describe("the package's public surface", () => {
  it("exports the host entry and the values a provider module consumes", () => {
    expect(Object.keys(publicSurface).toSorted()).toEqual(["default", "defineProvider"]);
  });

  it("names every type its documented signatures expose", () => {
    // The values are never used to run anything: this test fails at `tsc` when a
    // name stops being exported, which is the only way to check a type export.
    const headers: ProviderHeaders = { api: { "x-trace": "1" }, target: {} };
    const credentials: ProviderCredentials = {
      apiKey: "local-key",
      baseUrl: "https://search.internal",
      headers,
    };
    const connection: ProviderConnection = {
      apiKey: { required: true, env: ["LOCAL_SEARCH_KEY"] },
      baseUrl: { required: false, default: "https://search.internal" },
    };
    const optionDeclaration: ProviderOptionDeclaration = {
      env: ["LOCAL_ANSWER_MODEL"],
      default: "local-model",
    };
    const providerOptions: ProviderOptions = { model: "local-model" };
    const format: FetchFormat = "markdown";
    const searchFilters: SearchFilters = { recency: "week", includeDomains: ["example.com"] };
    const filterKey: SearchFilterKey = "recency";
    const filterPolicy: SearchFilterPolicy = {
      supportedKeys: ["recency", "includeDomains"],
      validate: (filters) => (filters.region === "XX" ? "does not support XX" : undefined),
    };
    const headerUsage: ProviderHeaderUsage = { api: true };
    const binary: FetchBinary = { bytes: new Uint8Array(), extension: ".bin" };
    const proxy: ProxySetting = { kind: "direct" };
    const search: SearchResult = { title: "hit", url: "https://example.com", snippet: "text" };
    const searchResponse: SearchResponse = { results: [search] };
    const fetchResponse: FetchResponse = { text: "body", contentType: "text/plain", binary };
    const runtime: ProviderRuntime = { proxy };

    const baseSearch: SearchContext = { filters: searchFilters, maxResults: 3 };
    const baseFetch: FetchBatchContext = { format, signal: new AbortController().signal };
    const baseFetchContext: FetchContext = baseFetch;
    const searchContext: SearchCallContext = {
      ...baseSearch,
      creds: credentials,
      runtime,
      options: providerOptions,
    };
    const pageOptions: FetchPageOptions = { format, headers: {} };
    const requestOptions: PageRequestOptions = { signal: baseFetch.signal };
    const fetchContext: FetchBatchCallContext = {
      ...baseFetch,
      creds: credentials,
      runtime,
      options: providerOptions,
      fetchPage: fetchPageDouble,
    };
    const singleFetchContext: FetchCallContext = fetchContext;
    const providerCallContext: ProviderCallContext = {
      creds: credentials,
      runtime,
      options: providerOptions,
    };
    const outcome: FetchItemOutcome = {
      ok: true,
      url: "https://example.com",
      response: fetchResponse,
    };
    const citation: AnswerCitation = { url: "https://example.com", title: "Example" };
    const answerResponse: AnswerResponse = { answer: "text", citations: [citation] };
    const baseAnswer: AnswerContext = { signal: baseFetch.signal };
    const answerContext: AnswerCallContext = {
      ...baseAnswer,
      creds: credentials,
      runtime,
      options: providerOptions,
    };
    const answerOperation: AnswerOperation = {
      async run(_query: string, _context: AnswerCallContext) {
        return answerResponse;
      },
    };
    const answering: ProviderDefinition = defineProvider({
      name: "answering",
      label: "Answering",
      answer: answerOperation,
    });
    const searchOperation: SearchOperation = {
      async run(_query: string, _context: SearchCallContext) {
        return searchResponse;
      },
    };
    const batchFetchOperation: BatchFetchOperation = {
      maxBatch: 2,
      async runMany(urls: readonly string[], context: FetchBatchCallContext) {
        const text = await context.fetchPage(urls[0]!);
        return [{ ok: true as const, url: urls[0]!, response: text }];
      },
    };
    const singleFetchOperation: SingleUrlFetchOperation = {
      quality: qualityCheck,
      async run(url: string, _format: FetchFormat, context: FetchCallContext) {
        return context.fetchPage(url);
      },
    };
    const fetchOperation: FetchOperation = batchFetchOperation;
    const singleProvider: ProviderDefinition = {
      name: "single",
      label: "Single",
      fetch: singleFetchOperation,
    };

    const fetcher: PageFetcher = {
      fetch: async (_url: string, _format: FetchFormat) => fetchResponse,
    };
    const provider: ProviderDefinition = defineProvider({
      name: "local",
      label: "Local Search",
      connection,
      headers: headerUsage,
      options: { model: optionDeclaration },
      search: searchOperation,
      fetch: batchFetchOperation,
    });

    expect(provider.name).toBe("local");
    expect(singleProvider.fetch).toBe(singleFetchOperation);
    expect(fetchOperation).toBe(batchFetchOperation);
    expect(answering.name).toBe("answering");
    expect(answerOperation.run).toEqual(expect.any(Function));
    expect(outcome.ok).toBe(true);
    expect(pageOptions.format).toBe("markdown");
    expect(searchContext.creds).toBe(credentials);
    expect(answerContext.creds).toBe(credentials);
    expect(singleFetchContext.creds.headers).toBe(headers);
    expect(providerCallContext.runtime).toBe(runtime);
    expect(singleFetchOperation.run).toEqual(expect.any(Function));
    expect(batchFetchOperation.runMany).toEqual(expect.any(Function));
    expect(provider.options).toEqual({ model: optionDeclaration });
    expect(answerContext.options).toBe(providerOptions);
    expect(requestOptions.signal).toBe(baseFetch.signal);
    expect(baseFetchContext.signal).toBe(baseFetch.signal);
    expect(fetcher.fetch).toEqual(expect.any(Function));
    expect(searchFilters.recency).toBe("week");
    expect(filterKey).toBe("recency");
    expect(filterPolicy.supportedKeys).toEqual(["recency", "includeDomains"]);
    expect(headerUsage.api).toBe(true);
    expect(binary.extension).toBe(".bin");
    expect(proxy.kind).toBe("direct");
    expect(qualityCheck).toEqual(expect.any(Function));
  });
});
