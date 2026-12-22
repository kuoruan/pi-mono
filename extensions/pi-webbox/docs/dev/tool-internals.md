# Tool internals

Result envelopes, dispatch order, truncation, and the host guard — the things an adapter or a provider module has to satisfy. For what each tool is for, see [tools.md](../tools.md).

## Result envelopes

Every tool returns `{ content: [{ type: "text", text }], details }`, and every partial result passed to `onUpdate` carries each field too.

### `web_search`

```ts
{
  content: [{ type: "text", text: string }], // "**Search results for \"<query>\":**"
                                             // then a numbered list of
                                             // "**title**\n   url\n   snippet"
  details: {
    query: string,
    backend: string,                         // the provider that actually ran
    resultCount: number,
    results?: Array<{ title: string, url: string, snippet: string }>,
    attempts?: Array<{                      // present when the search slot has fallbacks
      provider: string,
      outcome: "success" | "failure",
      category?: string,
      externalRequest: boolean,
      error?: string,
    }>,
    fallbackUsed?: boolean,                 // whether a fallback provider answered
  }
}
```

Zero results collapses the envelope to `content: [{ type: "text", text: 'No results found for "<query>".' }]`, `details.resultCount = 0`, and no `results` array.

With `queries`, `details` is `{ batch: true, backend?, queryCount, resultCount, queries }`, where each entry in `queries` has `{ query, status: "ok", backend, resultCount, results?, attempts?, fallbackUsed? }` or `{ query, status: "error", backend, error, attempts?, fallbackUsed? }`. The top-level `backend` is present only when every successful query used the same provider; each entry always reports its own provider. Entries remain in input order; a failed query does not discard successful ones, and the call throws only when all queries fail. Cancellation propagates immediately rather than being recorded as a query error.

### `web_fetch`

```ts
{
  content: [{ type: "text", text: string }], // header block + body
  details: {
    url: string,
    backend?: string,               // the provider that fetched it; absent for an interceptor
    title?: string,                 // <title> element, when present
    contentType?: string,
    contentLength?: number,         // from the Content-Length header
    truncation?: TruncationResult,  // present only when the body was truncated
    fullOutputPath?: string,        // temp file holding the un-truncated body
    savedPath?: string,             // temp file holding an original binary response
    preview?: {                     // the body's opening lines, for the TUI only
      lines: string[],              //   never the header or the footer
      omittedLines: number,         //   body lines past the preview
    },
    contentId?: string,             // opaque cache id when content cache is enabled
    cached?: boolean,               // true when served from the content cache
    attempts?: Array<{              // present when the fetch slot has fallbacks
      provider: string,
      outcome: "success" | "failure",
      category?: string,
      externalRequest: boolean,     // reached the provider; not a billing count
      error?: string,
    }>,
    fallbackUsed?: boolean,         // whether a fallback provider served the body
    pageCount?: number,             // PDF page count
    originalContentType?: string,   // original PDF content-type
    finalUrl?: string,              // URL after redirects (local PDF/binary responses)
  }
}
```

For a batch (`urls`), `details` is `{ batch: true, items, successCount, failureCount }`; each item is either the single-fetch details plus `ok: true`, or `{ url, ok: false, error }`. Items stay in input order. A partial failure is not an error result; the text contains each section or failure note.

The cache id is returned when the optional content cache stores a body; `web_cached_content` reads that body by id with `offset`/`limit` paging or `findText` matching. See [tools.md](../tools.md#web_cached_content).

The text content is prefixed with a header block before the body:

```
**Fetched:** <url>
**Title:** <title>
**Content-Type:** <content-type>
```

### `web_cached_content`

Registered only when the fetch slot is enabled and `fetch.cache.enabled` is `true`. `details` is `{ contentId, url, totalChars, offset, returnedChars, totalLines }` for paging, plus `{ matchCount, matches }` for `findText` lookup; `matchesTruncated: true` is added when more than the 20 returned matches exist. Page responses carry a continuation note when characters remain; `findText` is case-insensitive and cannot be combined with `offset`/`limit`. A missing or expired id throws `Cached content not found or expired: <id>`.

### `web_answer`

```ts
{
  content: [{ type: "text", text: string }], // the answer, then "**Sources:**" and one
                                             // "- [title](url)" line per citation, then a
                                             // line saying the answer is vendor synthesis
  details: {
    query: string,
    backend: string,                         // the provider that answered
    citationCount: number,
    citations?: Array<{ url: string, title?: string }>,
  }
}
```

Citations are deduplicated by URL, in the order the vendor returned them, and a citation without a title renders as its bare URL. Gemini's `title` is the page's title. xAI documents Grok's as the citation's label — the number matching the inline `[[N]](url)` link in the answer text — and it is used as-is when the vendor sends it as a string, so a Sources line can read `- [2](https://…)`; a numeric or missing label renders as the bare URL. When the vendor cites nothing the body says `(no sources cited)` rather than implying the answer is sourced.

An empty answer is a result, not an error: `No answer returned for "<query>".` with `citationCount: 0`. Vendors phrase refusals differently, so the envelope reports that nothing came back instead of classifying why.

## `web_fetch` dispatch order

Steps, first hit wins:

1. **URL interceptors** — currently only the opt-in GitHub interceptor, which returns `null` for anything that isn't a github.com code URL. The chain is empty when the interceptor is disabled. See [github-interceptor.md](../github-interceptor.md).
2. **The selected fetch provider** — either a vendor extraction endpoint (Tavily, Exa, You.com, Jina, Firecrawl, FastCRW, Kagi, Parallel, Linkup, Serper, Kimi, Z.AI, Ollama) or the built-in `http` provider, which is the HTTP pipeline plus the local text/Markdown conversion, PDF text extraction and binary saving. The `http` provider needs no credentials, and it is the fetch slot's default.

There is no other branch by default. The provider owns the answer: a failure, a cancellation or an invalid response there is reported rather than retried against the target URL. Re-fetching on the user's behalf would issue a second request they never asked for, and would turn a provider's error message into a silent scrape.

The opt-in exception is a configured `provider.fetch` chain. The host engine runs provider stages in order, resolving each candidate lazily and serving cache hits first; eligible failed items advance to the next candidate, while a whole-chunk rejection applies to every URL in that chunk and never causes same-provider single-URL replay. It tries the next listed provider after retryable network/HTTP failures, provider errors, and short HTML extraction (under 200 characters) from `http`. Each provider still owns its own request: an explicit per-call `provider`, an interceptor hit, a configuration error, an invalid request, a guard refusal, or cancellation never enters the fallback chain. A provider adapter may declare a verified multi-URL limit (`maxBatch`), letting one chunk reach a native batch endpoint; a single-URL provider declares `run(url, format, context)` and runs as `maxBatch: 1`. The same typed categories decide fallback for `provider.search` chains; search filters must be supported by every provider in the chain and are validated before any request. When caching is enabled, results from the content cache are checked per candidate provider before it makes a network request.

A provider module can hand a page to that same pipeline with `fetchPage(url, options?)`: the target URL is required, `options.format` defaults to the call's format, cancellation is always the call's `signal`, and the request carries the provider's configured `target` headers plus per-call extras — see [custom-providers.md](custom-providers.md). Its own API calls go through `globalThis.fetch`, outside this path.

Headers configured for a provider under `headers.<provider>.target` are added to a page fetch — see [configuration.md](../configuration.md#custom-request-headers).

### What each provider does with `format`

`format` is a request, not a guarantee: the local pipeline always honors it, while a vendor-backed provider honors it only where its API supports the format. The conversion uses `@mdream/js` and runs on the page fetcher, so it applies wherever the page is fetched here — the `http` provider and a module's `fetchPage()`.

| Provider                                               | `raw`                                       | Anything else                          |
| ------------------------------------------------------ | ------------------------------------------- | -------------------------------------- |
| Firecrawl                                              | the page's own HTML                         | its Markdown                           |
| FastCRW                                                | a format of its own: Markdown, text or HTML | same                                   |
| Tavily                                                 | asks its API for `markdown` or `text`       | same                                   |
| Serper                                                 | the page text — its least processed form    | Markdown, rendered only when asked for |
| Linkup                                                 | the page's own HTML when it is HTML         | its Markdown                           |
| Jina, You.com, Exa, Kagi, Parallel, Kimi, Z.AI, Ollama | their own representation                    | same                                   |

`details.contentType` reports which one came back.

## Per-call `provider` internals

The optional `provider` parameter routes a single call to a different configured provider without mutating persisted config and without a session restart.

At tool registration, the schema exposes only providers that declare the capability and whose declaration is satisfied, plus the provider configured for that slot. When no other provider qualifies, the parameter is omitted from the schema entirely. Saving in `/webbox` re-registers the tool, so the list follows the saved configuration without a restart; when the save changes _which tools_ exist, a restart is required and the command says so. Environment-variable changes take effect on the next start.

The named provider must satisfy its own declaration — the override does **not** inherit the configured provider's credentials, and a missing field throws the `Provider "<name>" needs …` error rather than silently falling back, so the caller can detect the misconfiguration. An override also short-circuits the configured provider entirely: a stale name in `provider.search` is neither read nor validated when an override is present.

An unknown name throws, naming the tool it was passed to and the providers that could have served it:

```
Unknown web_search provider: "bravo". Valid providers: brave, duckduckgo, mwmbl, tavily, serper, exa, youcom, jina, firecrawl, fastcrw, perplexity, kagi, parallel, linkup, searxng, ollama, deepseek, kimi, zai, baidu, doubao, minimax.
Unknown web_fetch provider: "bravo". Valid providers: tavily, serper, exa, youcom, jina, firecrawl, fastcrw, kagi, parallel, linkup, ollama, kimi, zai, http.
```

The schema always includes the provider this session bound that tool to, even when it is not ready: a missing key has to surface as an error from the tool that needs it, not as a silently narrower enum. DuckDuckGo, Mwmbl, SearXNG and Ollama are offered out of the box, because their declarations are satisfied without setup.

## Truncation and spillover

Bodies are truncated to 2000 lines / 50 KB. When truncation occurs the **full** body is written to a temp file under `$TMPDIR/pi-webbox-fetch-XXXXXX/content.txt`, the path is recorded in `details.fullOutputPath`, and a footer is appended to the content telling the model exactly what was omitted:

```
[Content truncated: showing 64 of 988 lines (3.2 KB of 61.4 KB).
 924 lines (58.2 KB) omitted. Full content saved to: /tmp/pi-webbox-fetch-Xa0k/content.txt]
```

The model can then read the temp file to recover the rest. This per-call spill is separate from the optional persistent content cache: `fullOutputPath` is a temp file path, while `web_cached_content` reads entries by opaque `contentId` under the cache directory.

Recognized binary responses are saved the same way under `$TMPDIR/pi-webbox-fetch-XXXXXX/content.<ext>` (mode `0600`), with `details.savedPath` naming the file and no cache entry. The extension comes from the response media type, and `format` does not apply. Before any body bytes are read, `fetch.maxDownloadSize` (default 20 MiB; config accepts byte numbers or human-readable sizes such as `"10MB"`) is compared with `Content-Length`; streaming reads stop at the same limit for responses whose header is absent or inaccurate.

## Host guard

`web_fetch` refuses a target at each stage, before the corresponding network call:

1. **The URL itself**, before the provider is resolved: it must parse, be `http:`/`https:`, and not be a private/loopback literal or name.
2. **The resolved address**, before each request: the hostname is resolved and refused when any answer is private or is not an IP literal. The validated addresses are then the only ones the socket may connect to: each request gets its own undici `Agent` whose `connect.lookup` can answer with those addresses and nothing else, so the connection cannot land somewhere the guard never approved.
3. **Every redirect hop**, before that hop's request: redirects are followed manually within the redirect cap, so a public URL cannot bounce the request somewhere the guard would have refused.

| Class                              | Refused                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| Loopback / unspecified             | `localhost`, `*.localhost`, `*.local`, `0.0.0.0/8`, `127.0.0.0/8`, `::`, `::1`                |
| RFC 1918 / CGNAT                   | `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`                              |
| Link-local                         | `169.254.0.0/16` (including cloud metadata at `169.254.169.254`), `fe80::/10`                 |
| IPv6 unique, site-local, multicast | `fc00::/7`, `fec0::/10`, `ff00::/8`                                                           |
| IPv4-mapped IPv6                   | `::ffff:0:0/96` and `::/96` are judged by the IPv4 rules (so `[::ffff:a9fe:a9fe]` is refused) |
| Reserved / test ranges             | `192.0.0.0/24`, `198.18.0.0/15`, TEST-NET-1/2/3, `224.0.0.0/4`, `240.0.0.0/4`                 |

Refusals surface as `Refusing to fetch non-public address: <host>`, or `Refusing to fetch <host>: it resolves to a blocked address` when the name is the problem. The URL check runs **before** the interceptor chain, so a private host cannot bypass it via a github.com-shaped path.

Only the `http` provider (and a module's `fetchPage()` delegation) retrieves a URL locally, so other paths that fetch on your behalf are outside this guard by design:

- **Delegated fetches.** A full provider's `web_fetch` sends the URL to the vendor instead of retrieving it here: Jina, Firecrawl, Exa, Tavily, You.com, FastCRW, Kagi, Parallel, Linkup, Serper, Kimi, Z.AI, and Ollama (its local or cloud endpoint). What that vendor may reach is its decision, not this extension's.
- **The GitHub interceptor.** It talks to github.com through `gh`/`git` only, after the same URL guard has cleared the URL.
- **Provider base URLs.** `SEARXNG_URL`, `OLLAMA_HOST`, `JINA_SEARCH_URL` or `JINA_READER_URL` pointing at `http://localhost` is intentional: the guard covers URLs `web_fetch` retrieves on the model's behalf, not provider endpoints.

## Throws

| Condition                    | Message shape                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Declared field is missing    | `Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.` / `Provider "gemini" needs an API key (set GEMINI_API_KEY). …` |
| Unknown provider name        | `Unknown web_<tool> provider: "<name>". Valid providers: …`                                                                                             |
| Provider API returns non-2xx | vendor-specific, with the status code — `Grok Answer API error (500)`, `Gemini Answer API error (401)`                                                  |
| URL or host refused          | `Refusing to fetch non-public address: <host>`, `Refusing to fetch <host>: it resolves to a blocked address`                                            |
| Response not 2xx             | reported by the provider, with the status; local `http` appends `Content-Type`, `Retry-After`, and a capped text-body diagnostic snippet                |
| Download exceeds the limit   | `PDF exceeds the 20MB size limit`, `Binary response exceeds the 100 bytes size limit` or `Response exceeds the … size limit` (`fetch.maxDownloadSize`)  |
| Content type unsupported     | `Unsupported content type: <header>. web_fetch supports text, PDF and recognized binary types.`                                                         |
| PDF refused or unreadable    | raw format, missing `%PDF-` signature, over `fetch.maxDownloadSize` (default 20 MiB), encrypted, corrupt, or no extractable text (OCR is not performed) |
| Cache miss                   | `Cached content not found or expired: <id>`                                                                                                             |
| Invalid provider chain       | reported as a slot error by `/webbox status`; that tool is not registered                                                                               |

Fetch providers additionally throw on an empty body or a provider-level failure (for example Firecrawl `success: false` or Tavily `failed_results`). A failing answer never falls back to another answer provider or to `web_search`.
