# Native batch fetch

Status: **Implemented.**

This document records the provider fetch seam and host engine: a multi-URL `web_fetch` call can use a vendor's native multi-URL endpoint when one exists. It is not an accepted ADR.

## Summary

`web_fetch` keeps its `url` / `urls` tool surface, but all fetch execution passes through one host engine whose provider seam is batch-shaped. A single URL is a one-element batch:

```ts
type FetchItemOutcome =
  | { ok: true; url: string; response: FetchResponse }
  | { ok: false; url: string; error: unknown };
```

A provider operation declares a static `maxBatch` and exposes `runMany(urls, context)`, returning one outcome per requested URL in any order; every outcome carries the exact requested URL so the host can validate coverage and restore input order. A single-URL provider declares `run(url, format, context)` directly; the host runs it as a `maxBatch: 1` candidate. A provider with a verified multi-URL endpoint declares its safe vendor limit and implements `runMany` directly.

The host owns interceptors, cache lookup and storage, provider chains, fallback eligibility, attempt records, chunking, concurrency, and result assembly. Adapters only translate a chunk of requested URLs into a vendor request and map the vendor response back to one outcome per URL. Native batching is automatic when the adapter declares a verified `maxBatch > 1`; there is no user-facing configuration switch.

## Goals and non-goals

**Goals**

- Use a vendor's native multi-URL endpoint when its contract can preserve per-URL results, URL identity, failures, and order.
- Keep one execution path for one URL and many URLs; no second fallback, cache, error path, or configuration branch for batch.
- Keep per-URL fallback independent: a failed URL advances in the provider chain without re-requesting URLs that already succeeded.
- Make provider capability and limits part of one static operation declaration, not duplicated metadata booleans or vendor-name checks.
- Preserve the existing `web_fetch` output shapes, cache semantics, interception order, guard behavior, truncation, and formatter behavior.

**Non-goals**

- No native batch contract for `web_search` until a provider exposes results attributable to each query. Multi-query arrays that return one combined ranked list do not meet that requirement.
- No timed cross-request coalescing, background queue, or batching across separate tool calls. Batching is bounded to one explicit `web_fetch` call.
- No automatic retry or replay of the same provider after failure. Fallback moves forward only in the configured provider chain; a whole-chunk rejection applies to every URL in that chunk without re-sending them individually.
- No new user-visible output field for batching. `FetchDetails` and the batch item envelopes stay the tool contract.

## Vendor evidence

Official references were consulted on 2026-12-16. The referenced pages do not display publication dates; direct fetching was blocked for some pages, so their official search excerpts were used. No paid-credential or live API tests were run.

### Fetch: candidates for native multi-URL requests

| Provider                       | Evidence status                                         | Official contract                                                                                                                                                                | Fit                                                                                                     |
| ------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Tavily Extract                 | Official reference read directly.                       | One URL or up to 20 URLs in one request; successful rows in `results`, per-URL failures in `failed_results`; request options apply to every URL; output order is not guaranteed. | Implemented as `maxBatch: 20`; adapter tests cover exact-URL mapping and per-URL failures.              |
| Parallel Extract               | Official reference read directly.                       | `urls` up to 20; `results` and `errors` per URL; each result/error carries a URL.                                                                                                | Single-URL `run` today; enabling native batch requires requested-URL mapping tests.                     |
| Exa Contents                   | Official search excerpt only; direct fetch was blocked. | `urls` or `ids` array (reference excerpt lists 1–100 URLs/IDs); `results` and per-URL `statuses`. Current adapter sends `ids: [url]`.                                            | Single-URL `run` today; verify `urls` vs `ids` and status/error mapping before enabling.                |
| Kagi Extract                   | Official reference read directly.                       | `pages` array of 1–10 URLs; page description says HTTP(S), while the schema requires HTTPS; each result carries a URL and either markdown or an error.                           | Single-URL `run` today; verify the scheme conflict and mixed HTTP/HTTPS behavior before enabling.       |
| You.com Contents               | Official search excerpt only; direct fetch was blocked. | `urls` list; the official API reference marks the Contents API deprecated.                                                                                                       | Do not use the deprecated endpoint for new batch support; revisit only with a supported extraction API. |
| Other built-in fetch providers | Current adapters call single-URL endpoints.             | Declare the single-URL `run` shape, which runs as `maxBatch: 1`, until an official multi-URL contract is verified.                                                               | No native batch until verified.                                                                         |

Sources:

- [Tavily Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract)
- [Parallel Extract](https://docs.parallel.ai/api-reference/extract/extract)
- [Exa Contents](https://exa.ai/docs/reference/get-contents)
- [Kagi Extract](https://kagi.com/api/docs/openapi/extract)
- [You.com Contents](https://you.com/docs/api-reference/contents)

A smaller HTTP request count is not the same as a lower bill. Tavily's Extract reference, for example, describes basic extraction as 1 credit per 5 successful URL extractions and advanced extraction as 2 credits per 5; billing is not per HTTP request. Native batching can reduce requests, connection overhead, and per-request rate pressure; billing changes depend on the vendor and must not be promised by the architecture.

### Search: not suitable for independent batch queries

| Provider          | Evidence status                       | Official contract                                                                                                                         | Why it cannot back `queries`                                                                                     |
| ----------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Brave Web Search  | Official search excerpt.              | `q` is one required search-query string.                                                                                                  | No multi-query request. Brave's per-request pricing cannot be reduced by batching inside one query call.         |
| Perplexity Search | Official reference read directly.     | `query` accepts one string or an array of up to five strings; `max_results` and `results` are combined across all queries in the request. | Results do not form per-query groups; the response contract says results from all queries share one ranked list. |
| Parallel Search   | Official search excerpt.              | `search_queries` accepts multiple queries, but returns one relevance-ordered `results` list for the request's objective.                  | Results are not attributable to individual queries.                                                              |
| Serper            | Official batch contract not verified. | Do not assume a batch endpoint from third-party wrappers.                                                                                 | Search contract remains single-query.                                                                            |

Sources:

- [Brave Web Search reference](https://api-dashboard.search.brave.com/api-reference/web/search/get)
- [Brave Search API pricing](https://api-dashboard.search.brave.com/documentation/pricing)
- [Perplexity Search API](https://docs.perplexity.ai/api-reference/search-post)
- [Parallel Web Search](https://docs.parallel.ai/api-reference/search/web)

The current `SearchOperation.run(query, context)` contract therefore remains single-query. A future provider with per-query grouped results could introduce a separate batch search operation then; no unused search batch abstraction is added now.

## Provider contract

### One provider definition for built-ins and user modules

Built-in providers and user-authored modules share one `ProviderDefinition` shape. A definition must declare at least one operation; `headers` optionally declares which configured header halves the provider reads, and `options` optionally declares string options with environment variables and defaults.

```ts
interface ProviderOptionDeclaration {
  env?: readonly string[];
  default?: string;
}

type ProviderOptions = Readonly<Record<string, string>>;

interface ProviderCallContext {
  creds: ProviderCredentials;
  runtime: ProviderRuntime;
  options: ProviderOptions;
}

interface SearchFilters {
  readonly recency?: SearchRecency;
  readonly includeDomains?: readonly string[];
  readonly excludeDomains?: readonly string[];
  readonly language?: string;
  readonly region?: string;
}

type SearchFilterKey = keyof SearchFilters;

interface SearchFilterPolicy {
  readonly supportedKeys: readonly [SearchFilterKey, ...SearchFilterKey[]];
  validate?(filters: SearchFilters): string | undefined;
}

interface SearchContext {
  readonly filters: SearchFilters;
  readonly maxResults: number;
  readonly signal?: AbortSignal;
}

interface SearchCallContext extends SearchContext, ProviderCallContext {}
interface FetchCallContext extends FetchContext, ProviderCallContext {
  fetchPage: FetchPage;
}
interface FetchBatchCallContext extends FetchCallContext, FetchBatchContext {}
interface AnswerCallContext extends AnswerContext, ProviderCallContext {}

interface SearchOperation {
  readonly filters?: SearchFilterPolicy;
  run(query: string, context: SearchCallContext): Promise<SearchResponse>;
}

type FetchQualityCheck = (
  response: FetchResponse,
  request: { url: string; format: FetchFormat },
) => string | undefined;

interface SingleUrlFetchOperation {
  run(url: string, format: FetchFormat, context: FetchCallContext): Promise<FetchResponse>;
  quality?: FetchQualityCheck;
  readonly maxBatch?: never;
  readonly runMany?: never;
}

interface BatchFetchOperation {
  readonly maxBatch: number;
  runMany(
    urls: readonly string[],
    context: FetchBatchCallContext,
  ): Promise<readonly FetchItemOutcome[]>;
  quality?: FetchQualityCheck;
  readonly run?: never;
}

type FetchOperation = SingleUrlFetchOperation | BatchFetchOperation;

interface AnswerOperation {
  run(query: string, context: AnswerCallContext): Promise<AnswerResponse>;
}

type ProviderDefinition = {
  readonly name: string;
  readonly label: string;
  readonly connection?: ProviderConnection;
  readonly headers?: ProviderHeaderUsage;
  readonly options?: Readonly<Record<string, ProviderOptionDeclaration>>;
} & (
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
```

`ProviderRuntime` carries the load's guarded `pageFetcher` and resolved `proxy` setting. The context factories in `src/catalog/context.ts` build every call context: they normalize `creds` and `options`, and `createFetchPage` binds `fetchPage` to the provider's configured `target` headers and the call's format and signal, validates the URL, options, headers and format, and throws a `configuration` `FetchError` when the load supplied no page fetcher. `fetchPage(url, options)` takes its target explicitly, so a batch call cannot lose the URL or leak headers across origins.

`src/runtime/prepare.ts`'s `prepareProvider(catalog, config, { tool, bound?, override?, pageFetcher?, env? })` checks the provider has that capability, resolves its connection, readiness and declared options, and returns `{ providerName, definition, creds, runtime, options, operation }`; for fetch it also returns `candidate: { name, maxBatch, quality?, runMany }`, normalizing a single-URL `run` operation to `maxBatch: 1` and wrapping `run`. Built-in providers export `*_PROVIDER_META` as `ProviderDefinition` values: `http` declares the single-URL `run` shape and its short-HTML `quality` hook, while Tavily declares `maxBatch: 20` with `runMany`. No provider constructor, `bind`, or `capabilities` boolean is part of the contract.

A provider implementing search and fetch shares one connection declaration and option declarations and may reuse helpers, but each operation is independent. Validation of returned search, answer and fetch envelopes happens once at the host boundary (`src/catalog/validate.ts` for search/answer responses and fetch outcomes, with the tool or engine checking URL coverage) before a success attempt is recorded; provider errors keep their existing messages and the payload is not echoed.

User modules default-export the same `ProviderDefinition` shape. The loader in `src/catalog/module-loader.ts` and its contract validator in `src/catalog/module-contract.ts` read and snapshot each operation's fields once under a per-file boundary, binds its functions to the exported provider object, rejects invalid shapes with a fixed diagnostic, and skips duplicate names. `defineProvider()` remains the only public identity helper.

### Outcome invariants

1. The returned array has one outcome for every requested URL, in any order; each outcome's `url` is exactly the requested URL, never a redirect or final URL.
2. The host builds a map by requested URL and rejects duplicate, missing, conflicting, or unknown URLs as a malformed adapter envelope. The whole covered chunk becomes `provider-error`; no outcome from that envelope is accepted or cached.
3. A vendor response row that cannot be attributed to a requested URL is handled inside the adapter before the envelope is returned. Missing, duplicated, or conflicting vendor rows make the affected requested URL an `ok: false` outcome; extra vendor rows not matching any request are ignored. A redirect URL is never used as an alias.
4. Redirects belong only in `response.finalUrl`; requested URL identity drives cache keys, provenance, and ordering.
5. A vendor-reported per-URL failure is `{ ok: false, url, error }`; adapters do not throw to signal one URL's failure.
6. Known per-URL request-shape constraints must be enforced inside the adapter before it builds the vendor request. The adapter returns `ok: false` for excluded URLs and sends only the remaining valid subset; if none remain, it makes no vendor request. Once an adapter excludes part of its input, it must return per-item failures for those exclusions together with outcomes for the sent subset in one complete envelope. If the vendor request for the sent subset later fails, the adapter maps that failure only to the URLs actually sent and still returns the exclusions; it cannot reject the whole call and shift the vendor error onto excluded inputs. A rejection is allowed only when the whole requested set was sent and failed as a call, or for cancellation.
7. Rejecting the promise is reserved for whole-call failures — resolution/authentication/quota/transport errors, an invalid whole request, a malformed vendor response, or cancellation — or post-response failures that apply to the call.
8. An outcome whose classified category is `cancelled` aborts the whole tool call immediately; cancellation is never recorded as a normal per-item failure and never advances fallback.
9. Adapters never consult metadata, interceptors, cache, or other providers, and never fall back or retry internally.
10. Returned `error` values pass through the existing error classification (`asFetchError`): a `FetchError` keeps its category; an unclassified error is a `provider-error`.

A malformed adapter envelope (wrong or unverifiable URL coverage, duplicate/conflicting outcomes, non-object outcome, missing/invalid response fields) fails the whole covered chunk as `provider-error`. A vendor response that itself reports one failed URL is different: the adapter returns a valid `ok: false` outcome for that URL, so only that URL may fall back.

### Mapping vendor responses

Adapters map vendor rows to requested URLs, not to array positions unless the vendor explicitly guarantees order. For each requested URL:

- Find the row or failure entry that identifies that exact requested URL.
- Missing, duplicated, or conflicting vendor rows make that URL fail as a per-item outcome; never guess a redirect alias or final URL.
- Extra vendor rows that do not correspond to an input are ignored after the requested rows are mapped.
- Success returns the normalized `FetchResponse` with the requested `url` in the outcome; failure returns the vendor message as an error (or a typed error when the adapter knows the class).
- Cache/provenance retain the requested URL; only the response may carry `finalUrl`.

## Host engine

The host module owns one pipeline for all fetch calls and exposes one entry point. It requires a non-empty, unique URL list in first-occurrence order; `web_fetch` performs URL normalization, validation, deduplication, and the tool's batch upper bound before calling it.

```ts
type FetchExecutionOptions = {
  format: FetchFormat;
  fresh: boolean;
  signal?: AbortSignal;
  chain: readonly (() => {
    name: string;
    maxBatch: number;
    quality?: FetchQualityCheck;
    runMany: (
      urls: readonly string[],
      context: FetchBatchContext,
    ) => Promise<readonly FetchItemOutcome[]>;
  })[];
  interceptors: Iterable<UrlInterceptor>;
  cache?: FetchCache;
};

type FetchExecutionItem =
  | { ok: true; url: string; text: string; details: FetchDetails }
  | { ok: false; url: string; error: FetchError };

function executeFetch(
  urls: readonly string[],
  options: FetchExecutionOptions,
): Promise<readonly FetchExecutionItem[]>;
```

The engine owns a fixed fetch concurrency bound (4) for preparation and provider calls; it is not exposed as a provider property or tool setting. The tool calls `executeFetch([url], options)` for `url` and unwraps the one item; it calls `executeFetch(urls, options)` for `urls` and renders the ordered items. The engine returns items in first-occurrence order; a single failed call still becomes the tool's thrown error, while a batch item failure stays in `BatchFetchDetails`. Execution policy does not branch on tool mode.

### Preparation

1. The tool normalizes and validates URLs, rejects mixed `url`/`urls`, applies the batch upper bound, and deduplicates while preserving first-occurrence order.
2. The engine runs the per-URL interceptor chain first. An intercepted URL is resolved with no provider request and never enters cache or a provider stage. An interceptor error is terminal for that item, not a provider failure. An interceptor may itself perform work (for example, a git clone), so "no provider request" does not mean zero side effects.
3. Items still unresolved are kept in deduplicated input order for provider stages. Preparation runs with bounded concurrency; a slow interceptor delays the first provider stage because the engine must know which URLs are eligible for a vendor request.

### Provider stages and fallback

Each pending item has a cursor over the ordered provider chain, internal attempt state, and `fallbackUsed` state.

For provider stage `k`:

1. Resolve candidate `k` lazily only if at least one item is pending at that stage. A resolution error is a terminal `configuration` failure for those items and never triggers fallback.
2. For each pending item, look up the content cache under `(candidate.name, url, format)`. Hits resolve immediately and record a non-external success attempt. Cache misses remain pending.
3. Split remaining URLs into chunks no larger than `candidate.maxBatch`. Dispatch chunks with the host concurrency bound (4); concurrency applies to real provider calls, not nested per-URL loops.
4. Call `candidate.runMany(chunkUrls, { format, signal })`. Validate the returned outcome envelope, map outcomes by exact requested URL, and restore input order. A success resolves the item under that provider and records an external success attempt.
5. For a failed item, classify its error. If the category is fallback-eligible and a later candidate exists, record the failure attempt, set `fallbackUsed`, advance the cursor, and leave it pending for the next stage. Otherwise record the failure and finish the item; a failure after earlier candidates wraps the final error with the chain summary, matching current details and messages.
6. If a whole chunk call rejects, classify once and apply the failure to all items in that chunk, then apply the normal fallback rule per item. The adapter contract only permits rejection when every URL in that chunk was sent and failed as a call (or for cancellation); an adapter that pre-excluded invalid URLs must resolve with the complete per-item envelope described above. A cancellation aborts the whole call immediately: no next stage, no fallback, no further chunks.

**Shared chunk-failure risk.** A whole-chunk rejection cannot always be attributed to one URL. It applies its category to every URL in the chunk and never triggers automatic single-URL re-sending or another same-provider call: an HTTP 400 from a bad URL must not multiply one request into a fresh request per URL, repeat a billed or side-effecting call, or circumvent ADR 0007's no-replay rule. An adapter must use the pre-send validation rule for constraints it knows about, and adapters whose vendor cannot provide reliable per-URL attribution or whose shared-failure risk is unacceptable keep `maxBatch: 1`. A future recovery path may be designed only from an official contract that guarantees the rejected request was not executed and not billed and that a safe retry is allowed.

A stage waits for its chunks before starting the next stage. This is a deliberate barrier: it keeps attempt order deterministic and lets all items that failed a candidate enter the next candidate together, which increases native batching at the chain tail. A per-item pipeline could also preserve each item's attempt order and start fallback sooner, but would split failed items across stages and reduce batching; the barrier trades tail latency for batching rate. It applies even to `maxBatch: 1` providers, so a fast failure waits for the slowest item in the same stage. No timer-based or cross-call aggregation is attempted; latency and request-count measurement should decide later whether a different scheduler is worth the complexity.

The short-HTML rule lives in the `http` provider's optional `quality` hook instead of a provider-name branch in the engine. The engine runs a candidate's `quality` hook after a successful response only when the fetch slot configured at least one fallback candidate (`hasFallback`, chain length greater than one), including the final candidate; a non-empty error string becomes a `content-quality` failure for that item. The `http` hook skips `raw` format, checks that the content classifies as HTML, and rejects bodies under the existing character threshold; a provider without a quality hook has none.

### Cache, override, interception, and assembly

- Cache lookup and storage remain per URL and per candidate provider. A cache hit never triggers a provider request; a provider success is stored only after the final response is accepted and is cacheable. `fresh` bypasses lookup and still stores a new result.
- Cache lookup for a candidate happens in that candidate's stage, after provider resolution and before chunking. Cache keys never see chunk boundaries. Cache lookup/store failures are best-effort: a lookup failure is a miss, a store failure omits `contentId`, and neither fails the fetch or replays the provider.
- A per-call `provider` override replaces the provider chain with that single candidate for every item; an override provider still resolves, batches, and runs the same stage logic, but has no fallback tail and emits no `attempts`/`fallbackUsed` fields (matching current single-provider output).
- An interceptor hit bypasses all provider stages and cache. Provider errors never bypass interceptors.
- Successful items go through the existing result assembly: truncation, spill files, binary saving, content headers, preview, cache `contentId`, and fallback notice text. Failures use the existing single/batch error formatting.
- Failures during post-response assembly (truncation spill or binary save) fail that item but never re-enter provider stages or trigger fallback; the provider success is not replayed. Assembly errors are wrapped into `FetchError` for the engine return type.
- Attempt state is tracked internally for every item, but `details.attempts` and `details.fallbackUsed` are emitted only when the original slot configured a fallback chain (length greater than one). Single-provider, interceptor, and override results omit both fields; cache-hit attempts in a fallback chain record `externalRequest: false`.
- `attempts[].externalRequest` means that item reached an outbound provider attempt. It is not a vendor billing unit and must not be summed as a bill or request count; one native batch request can produce many `externalRequest: true` item records.
- Final output is always in deduplicated first-occurrence order regardless of outcome or chunk completion order. `items` remains the batch result shape; a single `url` call unwraps the same internal outcome to the existing single-result or thrown-error shape.

### Provider modules and `fetchPage`

Because a batch call has no "current URL", the context's `fetchPage` delegate takes its target explicitly:

```ts
fetchPage(
  url: string,
  options?: { format?: FetchFormat; headers?: Readonly<Record<string, string>> },
): Promise<FetchResponse>
```

`url` is required and must be a valid HTTP(S) URL; `format` defaults to the call's format. An options argument, when present, must be an object; an invalid URL or non-object options throws a `TypeError`. `fetchPage` uses the guarded local HTTP pipeline, the provider's configured `target` headers for each URL origin, and the call's cancellation signal; extra headers must pass the existing header validation. The loader snapshots the fetch operation including its optional `quality` hook; the host validates returned outcomes and each `FetchResponse` through the shared validator before accepting a success. Provider modules declare either the single-URL `run` shape or the batch `maxBatch` + `runMany` shape, not both.

## No configuration switch

Native batching is automatic for a multi-URL call when the selected provider adapter declares `maxBatch > 1`. There is no `fetch.nativeBatch` config key. Native batching is an adapter transport choice, not an independent user policy, so there is no policy to configure:

- Providers without a verified native multi-URL endpoint declare the single-URL `run` shape and run with `maxBatch: 1`.
- Admission requires reliable per-URL attribution, pre-send validation of known per-URL constraints, an acceptable shared-failure risk, and checked vendor limits and billing rules. If those do not hold, the adapter declares the single-URL `run` shape; the host normalizes it to `maxBatch: 1`.
- Users who want independent per-URL requests can issue separate single-URL calls; no config branch or second execution engine is added for that.

If operational evidence later shows a provider's native batch is harmful, the local response is to lower that adapter's `maxBatch` to `1` and revisit its admission evidence. A deployment-wide policy would need a separate design and the same stage engine; it is not needed now.

## Worked example: `http → Tavily → Parallel`

Assume `format: "markdown"`, chain `[http, Tavily, Parallel]`, and a batch of seven unique URLs:

- `A`: cached result for `http`
- `B`: claimed by the GitHub interceptor
- `C`: `http` returns short HTML; Tavily succeeds
- `D`: `http` succeeds normally
- `E`: `http` fails retryably; Tavily reports a per-URL failure; Parallel succeeds
- `F`: `http` fails retryably; Tavily succeeds
- `G`: `http` fails retryably; Tavily reports a per-URL failure; Parallel succeeds

`maxBatch` is `1` for `http`, `20` for Tavily, and `20` for Parallel.

| Stage                       | Work                                                                                                                                                                   | Result                                | Provider requests              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------ |
| Preparation                 | Interceptor claims B.                                                                                                                                                  | B resolved; A, C, D, E, F, G pending. | 0 provider requests            |
| `http` (`maxBatch: 1`)      | Cache lookup for A hits under `http`. C, D, E, F, G each get a one-item call, bounded by concurrency 4. D succeeds; C fails `content-quality`; E, F, G fail retryably. | A, B, D resolved; C, E, F, G advance. | 5 (two waves at concurrency 4) |
| `Tavily` (`maxBatch: 20`)   | C, E, F, G are one chunk. Response has success for C and F, `failed_results` for E and G.                                                                              | C, F resolved; E, G advance.          | 1                              |
| `Parallel` (`maxBatch: 20`) | E and G are one chain-tail chunk.                                                                                                                                      | E, G resolved.                        | 1                              |

Final items are ordered A, B, C, D, E, F, G. Attempts per item record only stages that item reached; `fallbackUsed` is true for C, E, F, G. Total provider requests are 7 (5 + 1 + 1), vs 11 with single-provider requests only (C: 2, D: 1, E: 3, F: 2, G: 3). A and B make zero provider requests; B's interceptor may still perform its own work.

## Alternatives and trade-offs

- **Two fetch shapes instead of one batch-shaped operation.** The single-URL `run` shape saves adapters from wrapping one response in a one-element outcome array; the host normalizes it to `maxBatch: 1`. Declaring both shapes on one operation is rejected.
- **Tool-layer-only concurrency.** Simple, but never uses vendor multi-URL endpoints and cannot reduce request count. It remains the behavior for `maxBatch: 1` adapters, which the same engine handles by chunking into one-item calls.
- **Letting each adapter batch all URLs internally.** Hides vendor limits and per-item fallback policy inside every provider and makes cross-provider fallback, cache, and attempts inconsistent. The host owns chunking and only hands a provider a chunk within its declared limit.
- **Combining independent tool calls.** A timer or background queue could fill vendor batches further, but it would delay tool results, complicate cancellation and billing, and divorce one provider request from one visible tool call. Each call batches only its own URLs.
- **Keeping separate capability flags or instance properties.** A `batch: true` flag, `fetchMaxBatch` field, and instance `maxBatch` can disagree. The static operation descriptor is the single source of truth; custom loader snapshots keep it immutable.
- **A global config switch.** `fetch.nativeBatch` would expose an adapter transport choice as configuration without a separate user policy. Provider descriptors and the shared engine are sufficient; lowering an adapter's `maxBatch` handles a provider-level problem, and single-URL calls remain available for independent requests.
- **Stage barriers.** The engine waits for all chunks in a provider stage before advancing failures. A per-item pipeline could also preserve each item's attempt order and start fallback sooner, but would split failed items across stages and reduce native batching. The barrier is the initial choice; measure latency and request count before reconsidering scheduling.
