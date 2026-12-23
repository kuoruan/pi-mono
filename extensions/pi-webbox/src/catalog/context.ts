/**
 * Call-context factories for built-in and provider modules. They normalize
 * resolved credentials and provider options, bind the guarded page fetcher to
 * the provider's target headers, and keep `fetchPage` validation and header
 * scoping in one place.
 */

import { FetchError } from "#src/support/errors.ts";
import { targetHeadersFor, isValidHeader, mergeHeaders } from "#src/support/headers.ts";
import { cloneSearchFilters } from "#src/support/search-filters.ts";
import { isHttpUrl, originOf } from "#src/support/url.ts";
import { isRecord } from "#src/support/values.ts";

import type {
  AnswerCallContext,
  FetchBatchCallContext,
  FetchFormat,
  FetchPage,
  FetchPageOptions,
  FetchResponse,
  ProviderCredentials,
  ProviderOptions,
  ProviderRuntime,
  ProviderHeaders,
  SearchCallContext,
  SearchFilters,
} from "./types.ts";

const NO_PROVIDER_OPTIONS: ProviderOptions = Object.freeze({});

function resolveCredentials(creds: ProviderCredentials): ProviderCredentials {
  return {
    ...creds,
    apiKey: creds.apiKey || undefined,
    baseUrl: creds.baseUrl || undefined,
  };
}

interface FetchPageBinding {
  runtime: ProviderRuntime;
  format: FetchFormat;
  signal?: AbortSignal;
  headers?: ProviderHeaders;
}

function createFetchPage(binding: FetchPageBinding): FetchPage {
  const { runtime, format: defaultFormat, signal, headers } = binding;
  const fetcher = runtime.pageFetcher;
  if (!fetcher) {
    throw new FetchError("configuration", "No page fetcher was supplied for this load");
  }
  const configuredFor = (origin: string) => targetHeadersFor(headers, origin);
  return (url: string, options?: FetchPageOptions): Promise<FetchResponse> => {
    if (typeof url !== "string" || !isHttpUrl(url)) {
      throw new TypeError("fetchPage requires a valid http:// or https:// URL");
    }
    if (options !== undefined && !isRecord(options)) {
      throw new TypeError("fetchPage options must be an object when set");
    }
    const opts: FetchPageOptions | undefined = options;
    const extra = opts?.headers;
    if (extra !== undefined && !isRecord(extra)) {
      throw new Error('fetchPage: unusable request header "headers"');
    }
    for (const [name, value] of Object.entries(extra ?? {})) {
      if (typeof value !== "string" || !isValidHeader(name, value)) {
        throw new Error(`fetchPage: unusable request header "${name}"`);
      }
    }
    const format = opts?.format ?? defaultFormat;
    if (format !== "text" && format !== "markdown" && format !== "raw") {
      throw new TypeError("fetchPage format must be text, markdown, or raw");
    }
    const asked = originOf(url);
    return fetcher.fetch(url, format, {
      signal,
      headersFor: (origin) =>
        mergeHeaders(configuredFor(origin), origin === asked ? extra : undefined),
    });
  };
}

interface ProviderCallInput {
  creds: ProviderCredentials;
  runtime: ProviderRuntime;
  signal?: AbortSignal;
  optionsValues?: ProviderOptions;
}

interface SearchCallContextInput extends ProviderCallInput {
  maxResults: number;
  filters?: SearchFilters;
}

export function createSearchCallContext(input: SearchCallContextInput): SearchCallContext {
  const { creds, runtime, maxResults, signal, filters, optionsValues } = input;
  return {
    filters: cloneSearchFilters(filters),
    maxResults,
    signal,
    creds: resolveCredentials(creds),
    runtime,
    options: optionsValues ?? NO_PROVIDER_OPTIONS,
  };
}

interface FetchCallContextInput extends ProviderCallInput {
  format: FetchFormat;
}

export function createFetchCallContext(input: FetchCallContextInput): FetchBatchCallContext {
  const { creds, runtime, format, signal, optionsValues } = input;
  const resolved = resolveCredentials(creds);
  const fetchPage = createFetchPage({
    runtime,
    format,
    signal,
    headers: resolved.headers,
  });
  return {
    creds: resolved,
    runtime,
    options: optionsValues ?? NO_PROVIDER_OPTIONS,
    format,
    signal,
    fetchPage,
  };
}

export function createAnswerCallContext(input: ProviderCallInput): AnswerCallContext {
  const { creds, runtime, signal, optionsValues } = input;
  return {
    creds: resolveCredentials(creds),
    runtime,
    options: optionsValues ?? NO_PROVIDER_OPTIONS,
    signal,
  };
}
