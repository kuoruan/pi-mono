# Tools

`pi-webbox` registers `web_search` and `web_fetch`, registers `get_web_content` when the optional content cache is enabled, and registers `web_answer` only when you enable it. Pick by what you need back:

| Tool              | Returns                                                                  | Use it for                                    |
| ----------------- | ------------------------------------------------------------------------ | --------------------------------------------- |
| `web_search`      | titles, URLs and snippets                                                | finding out what exists, and where            |
| `web_fetch`       | one page or a batch of pages, as text/Markdown/raw or extracted PDF text | reading pages you or a search already found   |
| `get_web_content` | a slice or text match from cached page content                           | paging through a page or searching within it  |
| `web_answer`      | a synthesized answer plus its sources                                    | a direct question you want answered, not read |

## `web_search`

Queries the provider configured for the `search` slot and returns titled results with URLs and snippets.

```ts
web_search({
  query?: string,                     // one query; provide query or queries
  queries?: string[],                 // batch of up to 5 queries; either/or with query
  max_results?: number,               // 1-10 per query, default 5
  recency?: "day" | "week" | "month" | "year",
  include_domains?: string[],         // up to 10 hostnames
  exclude_domains?: string[],         // up to 10 hostnames
  provider?: "<configured-provider>", // one call, another usable provider
})
```

`max_results` is clamped rather than rejected: below `1` becomes `1`, above `10` becomes `10`, omitted becomes `5`. A query that matches nothing is a normal result — `No results found for "<query>".` — not an error.

`query` and `queries` are mutually exclusive. Batch searches run up to 3 queries at a time and return results in input order; a failed query is recorded in `details.queries` without hiding the others, and the call throws only when every query fails.

The filter parameters are opt-in provider capabilities. A provider that does not declare a filter rejects the call before sending a request, for example `Provider "duckduckgo" does not support recency filtering.` Supported filters:

| Filter            | Providers that declare it                               |
| ----------------- | ------------------------------------------------------- |
| `recency`         | Brave, Tavily, Serper, SearXNG, Exa, Firecrawl, You.com |
| `include_domains` | Tavily, Exa, Firecrawl, You.com                         |
| `exclude_domains` | Tavily, Exa, Firecrawl, You.com                         |

Domain entries must be bare hostnames such as `example.com`; invalid entries are rejected before the provider runs. The call also fails when the provider's declared credential is missing (`Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.`), when `provider` names something that cannot search, or when the provider's API returns a non-2xx status with that status in the message.

When the `search` slot is a provider list, retryable network/HTTP failures can try the next provider in order. Every provider in the chain must support the requested filters; otherwise the call is rejected before any request rather than silently switching providers. An explicit per-call `provider` bypasses the chain. `details.attempts`, `details.fallbackUsed` and a fallback note in the text describe each attempt; every failed chain summarizes all attempts. A missing key, cancellation, invalid request or unsupported filter never triggers fallback.

## `web_fetch`

Reads one http/https URL, or a batch of URLs, through the provider configured for the `fetch` slot.

```ts
web_fetch({
  url?: string,                             // one URL; provide url or urls
  urls?: string[],                          // batch of up to 10 URLs; either/or with url
  format?: "text" | "markdown" | "raw",     // default "text"
  fresh?: boolean,                          // bypass the content cache for this call
  provider?: "<configured-fetch-provider>", // one call, another usable provider
})
```

Batch URLs are trimmed, deduplicated, fetched with bounded concurrency and returned in input order. One failed URL does not hide the others: its error sits in `details.items`, alongside `successCount` and `failureCount`.

| `format`         | An HTML page                                                                                 | Other textual content |
| ---------------- | -------------------------------------------------------------------------------------------- | --------------------- |
| `text` (default) | tags stripped, block structure kept as line breaks                                           | body as received      |
| `markdown`       | converted to GitHub-flavoured Markdown, relative links made absolute, page furniture dropped | body as received      |
| `raw`            | body as received                                                                             | body as received      |

The built-in `http` provider does that conversion locally. A vendor extraction endpoint returns its own representation instead — Markdown, plain text or the page's HTML, depending on the vendor — and `details.contentType` says what actually came back. `details.title`, `details.truncation` and `details.fullOutputPath` describe the page; the full result envelope is in [tool internals](dev/tool-internals.md#result-envelopes).

For PDF responses, the local `http` provider extracts text page by page and reports `details.pageCount`, `details.originalContentType` and `details.finalUrl`. PDFs are capped at 20 MB, must carry a valid `%PDF-` signature, and cannot be fetched with `format: "raw"`. Encrypted, corrupt and image-only PDFs fail explicitly; OCR is not performed.

Long bodies are truncated to 2000 lines / 50 KB. When that happens the complete body is written to a temp file, `details.fullOutputPath` names it, and the tool's text says exactly what was omitted and where the rest is:

```
[Content truncated: showing 64 of 988 lines (3.2 KB of 61.4 KB).
 924 lines (58.2 KB) omitted. Full content saved to: /tmp/pi-webbox-fetch-Xa0k/content.txt]
```

**Who fetches matters.** With `http` — the default — the page is retrieved locally and the host guard (private and loopback addresses, every redirect hop) applies. Naming a vendor hands the URL to that vendor instead: it fetches the page itself, bills the call, and decides what it may reach. `details.backend` reports which provider actually fetched.

`web_fetch` throws when the URL is invalid or not http/https, when `provider` names something that cannot fetch, when the host guard refuses the target, when the response is not 2xx, or when the content type is unsupported (`text/*`, `+json`/`+xml`, the known textual `application/*` types and `application/pdf` are accepted; images, audio and video are refused). A vendor's own failure or an empty body surfaces as that vendor's error.

When the `fetch` slot is a provider list, retryable network/HTTP failures and short HTML text (under 200 characters) from the local `http` provider can try the next listed provider. Explicit `provider` calls, interceptor hits, cancellation, configuration/request errors and guard refusals never trigger fallback. When fallback is used, `details.fallbackUsed` and `details.attempts` record each provider tried, and the tool text says so. Default single-provider behavior is unchanged when the slot names one provider.

The fetch path in detail — dispatch order, the guard's address ranges, truncation internals — is in [tool internals](dev/tool-internals.md).

## `get_web_content`

Registered only when `cache.enabled` is `true` and the fetch slot is enabled. Eligible successful `web_fetch` results then carry an opaque `details.contentId`; use it to page through the cached body or find passages without reading it all:

```ts
get_web_content({
  contentId: string,
  offset?: number,     // character offset, default 0
  limit?: number,      // 1-50000, default 20000
  findText?: string,   // case-insensitive search; cannot combine with offset/limit
})
```

Cache entries live under `<agent-dir>/webbox/cache/content/` with directory mode `0700` and file mode `0600`, default TTL 60 minutes, at most 128 entries and 128 MiB. Credentials, cookies, original headers, errors and guard-refused requests are never stored; fetches that use configured provider `target` headers are not cached by default. `fresh: true` bypasses a cached hit and stores the new result. Invalid or expired ids report `Cached content not found or expired`. Cache settings are in [configuration.md](configuration.md#content-cache).

## `web_answer`

Registered only when `provider.answer` names a provider, so an existing config gains no tool and no vendor spend. The provider searches the web on your behalf and returns a synthesized answer with the sources it cites.

```ts
web_answer({
  query: string,                             // required — the full question, not keywords
  provider?: "<configured-answer-provider>", // one call, another usable provider
})
```

There is no `max_results`: the vendor decides how many sources to consult. Citations come back as a `Sources:` list; when the vendor cites nothing the body says `(no sources cited)`. An empty answer is a result, not an error: `No answer returned for "<query>".`

The built-in providers are `grok` (`XAI_API_KEY`) and `gemini` (`GEMINI_API_KEY`), or a module of your own. Gemini cites Google redirect links, which its terms forbid shortening, so they are returned as received; Grok returns the cited URLs directly.

**Cost and trust.** Each call is a model call at the vendor, billed by the vendor, with a model this extension pins — changing it takes an extension update. The answer is unverified synthesis over pages the model chose: check key facts against the citations. A failing answer never falls back to another answer provider or to `web_search` — a paid call that failed is reported, not quietly retried elsewhere.

It throws when the provider's declared credential is missing, or when its API returns a non-2xx status (`Grok Answer API error (500)`).
