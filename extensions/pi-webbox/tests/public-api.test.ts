/**
 * The package's public surface, as a consumer sees it: what `pi-webbox` exports
 * at run time, and which names a type-only consumer (an embedder, a custom
 * provider module) can write down.
 *
 * A value export is a promise someone imports it; a type export is a promise
 * someone can name it. Both are pinned here, because nothing else in the suite
 * would notice a renamed or dropped member: every other test imports the module
 * that owns the behaviour, not the entry point.
 */

import { describe, expect, it } from "vitest";

import {
  createInterceptorChain,
  defineProvider,
  type AnswerCallContext,
  type AnswerCitation,
  type AnswerContext,
  type AnswerOperation,
  type AnswerResponse,
  type BatchFetchOperation,
  type FetchBatchCallContext,
  type FetchBatchContext,
  type FetchCallContext,
  type FetchFormat,
  type FetchItemOutcome,
  type FetchOperation,
  type FetchPage,
  type FetchPageOptions,
  type FetchResponse,
  type GitHubInterceptor,
  type InterceptorChain,
  type PageFetcher,
  type PageRequestOptions,
  type ProviderCallContext,
  type ProviderConnection,
  type ProviderCredentials,
  type ProviderDefinition,
  type ProviderHeaders,
  type ProviderOptionDeclaration,
  type ProviderOptions,
  type ProviderRuntime,
  type RegisterOptions,
  type SearchCallContext,
  type SearchContext,
  type SearchOperation,
  type SearchResponse,
  type SearchResult,
  type SingleUrlFetchOperation,
} from "#root/index.ts";
import * as publicSurface from "#root/index.ts";

const fetchPageDouble: FetchPage = async (url: string) => ({ text: url });

describe("the package's public surface", () => {
  it("exports exactly the values an embedder or a provider module consumes", () => {
    expect(Object.keys(publicSurface).toSorted()).toEqual([
      "createInterceptorChain",
      "default",
      "defineProvider",
      "registerWebTools",
    ]);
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
    const search: SearchResult = { title: "hit", url: "https://example.com", snippet: "text" };
    const searchResponse: SearchResponse = { results: [search] };
    const fetchResponse: FetchResponse = { text: "body", contentType: "text/plain" };
    const runtime: ProviderRuntime = {};

    const baseSearch: SearchContext = { maxResults: 3 };
    const baseFetch: FetchBatchContext = { format, signal: new AbortController().signal };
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
    const chain: InterceptorChain = createInterceptorChain();
    const github: GitHubInterceptor | null = null;
    const provider: ProviderDefinition = defineProvider({
      name: "local",
      label: "Local Search",
      connection,
      options: { model: optionDeclaration },
      search: searchOperation,
      fetch: batchFetchOperation,
    });
    const options: RegisterOptions = {
      interceptors: { github: false },
      pageFetcher: fetcher,
      interceptorChain: chain,
    };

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
    expect(options.pageFetcher).toBe(fetcher);
    expect(options.interceptorChain).toBe(chain);
    expect(requestOptions.signal).toBe(baseFetch.signal);
    expect(github).toBeNull();
    expect(chain.describe()).toEqual([{ name: "github", enabled: false }]);
  });
});
