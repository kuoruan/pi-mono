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
  type AnswerCitation,
  type AnswerContext,
  type AnswerResponse,
  type CustomAnswerContext,
  type CustomFetchContext,
  type CustomProvider,
  type CustomSearchContext,
  type FetchContext,
  type FetchFormat,
  type FetchPageOptions,
  type FetchResponse,
  type GitHubInterceptor,
  type InterceptorChain,
  type PageFetcher,
  type PageRequestOptions,
  type ProviderConnection,
  type ProviderCredentials,
  type ProviderHeaders,
  type RegisterOptions,
  type SearchContext,
  type SearchResponse,
  type SearchResult,
} from "#root/index.ts";
import * as publicSurface from "#root/index.ts";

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
    const format: FetchFormat = "markdown";
    const search: SearchResult = { title: "hit", url: "https://example.com", snippet: "text" };
    const searchResponse: SearchResponse = { results: [search] };
    const fetchResponse: FetchResponse = { text: "body", contentType: "text/plain" };

    const baseSearch: SearchContext = { maxResults: 3 };
    const baseFetch: FetchContext = { signal: new AbortController().signal };
    const customSearch: CustomSearchContext = { ...baseSearch, creds: credentials };
    const pageOptions: FetchPageOptions = { url: "https://example.com", format, headers: {} };
    const requestOptions: PageRequestOptions = { signal: baseFetch.signal };
    const customFetch: CustomFetchContext = {
      ...baseFetch,
      creds: credentials,
      fetchPage: async (options?: FetchPageOptions) => ({ text: options?.url ?? "own URL" }),
    };
    const citation: AnswerCitation = { url: "https://example.com", title: "Example" };
    const answerResponse: AnswerResponse = { answer: "text", citations: [citation] };
    const baseAnswer: AnswerContext = { signal: baseFetch.signal };
    const customAnswer: CustomAnswerContext = { ...baseAnswer, creds: credentials };
    const answering: CustomProvider = defineProvider({
      name: "answering",
      label: "Answering",
      async answer(_query: string, _context: CustomAnswerContext) {
        return answerResponse;
      },
    });

    const fetcher: PageFetcher = {
      fetch: async (_url: string, _format: FetchFormat) => fetchResponse,
    };
    const chain: InterceptorChain = createInterceptorChain();
    const github: GitHubInterceptor | null = chain.github;
    const provider: CustomProvider = defineProvider({
      name: "local",
      label: "Local Search",
      connection,
      async search(_query: string, _context: CustomSearchContext) {
        return searchResponse;
      },
      async fetch(_url: string, _format: FetchFormat, context: CustomFetchContext) {
        return context.fetchPage(pageOptions);
      },
    });
    const options: RegisterOptions = {
      interceptors: { github: false },
      pageFetcher: fetcher,
      interceptorChain: chain,
    };

    expect(provider.name).toBe("local");
    expect(customSearch.creds).toBe(credentials);
    expect(customFetch.creds.headers).toBe(headers);
    expect(options.pageFetcher).toBe(fetcher);
    expect(options.interceptorChain).toBe(chain);
    expect(requestOptions.signal).toBe(baseFetch.signal);
    expect(customAnswer.creds).toBe(credentials);
    expect(answering.name).toBe("answering");
    expect(github).toBeNull();
  });
});
