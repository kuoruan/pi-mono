# Tools

`pi-webbox` registers `web_search` when the search slot is enabled and `web_fetch` when the fetch slot is enabled. It also registers `web_cached_content` when the fetch slot is enabled and the optional content cache is on, and `web_answer` only when you enable it. Pick by what you need back:

| Tool                 | Returns                                                                                                            | Use it for                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `web_search`         | titles, URLs and snippets                                                                                          | finding out what exists, and where            |
| `web_fetch`          | one page or a batch of pages, returned as text, Markdown or raw content, extracted PDF text or a saved binary file | reading pages you or a search already found   |
| `web_cached_content` | a slice or text match from cached page content                                                                     | paging through a page or searching within it  |
| `web_answer`         | a synthesized answer plus its sources                                                                              | a direct question you want answered, not read |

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
  language?: string,                  // two-letter ISO 639-1 code, e.g. "en"
  region?: string,                    // two-letter ISO 3166-1 code, e.g. "us"
  provider?: "<configured-provider>", // one call, another usable provider
})
```

`max_results` is clamped rather than rejected: values below `1` become `1`, values above `10` become `10`, and an omitted value becomes `5`. A query that matches nothing returns a normal result, `No results found for "<query>".`, rather than an error.

`query` and `queries` are mutually exclusive. Batch searches run up to 3 queries at a time and return results in input order; a failed query is recorded in `details.queries` without hiding the others, and the call throws only when every query fails.

Filters are opt-in provider capabilities. A provider that does not declare a filter rejects the call before sending a request, for example `Provider "duckduckgo" does not support recency filtering.` Supported filters:

| Filter            | Providers that declare it                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `recency`         | Brave, Tavily, Serper, SearXNG, Exa, Firecrawl, You.com, FastCRW, Perplexity, Parallel, Linkup, Kagi, Baidu, Doubao, Kimi |
| `include_domains` | Tavily, Exa, Firecrawl, You.com, FastCRW, Perplexity, Parallel, Linkup, Baidu, Doubao, Jina, Kimi                         |
| `exclude_domains` | Tavily, Exa, Firecrawl, You.com, FastCRW, Perplexity, Parallel, Linkup, Baidu, Doubao                                     |
| `language`        | Brave, Serper, SearXNG, Jina, Perplexity, You.com, FastCRW                                                                |
| `region`          | Brave, Serper, Jina, Perplexity, You.com, Firecrawl, Parallel, Kagi                                                       |

Domain entries must be bare hostnames such as `example.com`; invalid entries are rejected before the provider runs. `language` takes a two-letter ISO 639-1 code (such as `en` or `zh`); `region` takes a two-letter ISO 3166-1 alpha-2 code (such as `us` or `cn`). Both are case-insensitive and normalized before the request. `language` is a preference, not a strict result-language guarantee; providers differ in whether it affects result language, interface language or ranking. Some providers accept only a subset of language or region codes; unsupported codes are rejected before the request. Firecrawl rejects using `include_domains` and `exclude_domains` together; Jina accepts one included domain, Kimi accepts up to five included domains, and Doubao accepts up to five excluded domains. The call also fails when the provider's declared credential is missing (`Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.`), when `provider` names something that cannot search, or when the provider's API returns a non-2xx status; the status appears in the error message.

When the `search` slot is a provider list, retryable network/HTTP failures and provider errors can try the next provider in order. Every provider in the chain must support the requested filters; otherwise the call is rejected before any request instead of switching providers silently. An explicit per-call `provider` bypasses the chain. `details.attempts`, `details.fallbackUsed` and a fallback note in the text describe each attempt; every failed chain summarizes all attempts. A missing key, cancellation, invalid request or unsupported filter never triggers fallback.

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

The built-in `http` provider performs this conversion locally. A provider that calls a vendor extraction API returns the representation its endpoint produces — Markdown, plain text or page HTML — and `details.contentType` reports what actually came back. `details.title`, `details.truncation` and `details.fullOutputPath` describe the page; the full result envelope is in [tool internals](dev/tool-internals.md#result-envelopes).

For PDF responses, the local `http` provider extracts text page by page and reports `details.pageCount`, `details.originalContentType` and `details.finalUrl`. Text-based PDFs, including CJK documents that rely on predefined CMaps, are decoded locally; Kangxi radicals and CJK compatibility ideographs are normalized. PDFs use the download limit in `fetch.maxDownloadSize` (default 20 MiB), must carry a valid `%PDF-` signature, and cannot be fetched with `format: "raw"`. Encrypted, corrupt and image-only PDFs fail explicitly; OCR is not performed.

Recognized binary media types — common image, audio, video and font types; archives; office documents (`doc`/`docx`, `xls`/`xlsx`, `ppt`/`pptx`, OpenDocument, RTF); `application/csv`; and `application/octet-stream` — are not decoded. The local `http` provider checks the response size against `fetch.maxDownloadSize` (default 20 MiB) before reading the body and again while streaming, saves the original bytes to a temp file under `$TMPDIR/pi-webbox-fetch-XXXXXX/content.<ext>`, and reports `details.savedPath` plus a `Binary content saved to: …` line. The filename extension follows the response media type; `.bin` is used for `application/octet-stream`, while `text/csv` is returned as text rather than saved. Files are written with mode `0600`, and the model can read images from that path with its own file tools. `format` is ignored for binary responses, and binary responses are not stored in the content cache. Any other media type is refused with `Unsupported content type: …`.

Long bodies are truncated to 2000 lines / 50 KB. When that happens the complete body is written to a temp file, `details.fullOutputPath` names it, and the tool's text says exactly what was omitted and where the rest is:

```
[Content truncated: showing 64 of 988 lines (3.2 KB of 61.4 KB).
 924 lines (58.2 KB) omitted. Full content saved to: /tmp/pi-webbox-fetch-Xa0k/content.txt]
```

**Who fetches matters.** With `http` — the default — the page is retrieved locally and the host guard (private and loopback addresses, every redirect hop) applies. Naming a provider that fetches remotely hands it the URL instead: it fetches the page itself, may bill the call, and decides what it may reach. `details.backend` reports which provider actually fetched.

`web_fetch` throws when the URL is invalid or not http/https, when `provider` names something that cannot fetch, when the host guard refuses the target, when the response is not 2xx, when a local download exceeds `fetch.maxDownloadSize`, when the content type is unsupported, or when a PDF is requested with `format: "raw"` or cannot be read. On a local `http` non-2xx response, the error includes `Content-Type`, `Retry-After` when present, and a whitespace-normalized snippet of up to 300 characters for text-like error bodies; the snippet is diagnostic only and is never cached or returned as page content. The local `http` provider decodes `text/*`, `+json`/`+xml`, the known textual `application/*` types and `application/pdf`; recognized binary types are saved locally, and everything else is refused. A provider's own failure or an empty body surfaces as that provider's error.

When the `fetch` slot is a provider list, retryable network/HTTP failures, provider errors, and short HTML text (under 200 characters) from the local `http` provider can try the next listed provider. Explicit `provider` calls, interceptor hits, cancellation, configuration/request errors and guard refusals never trigger fallback. When fallback is used, `details.fallbackUsed` and `details.attempts` record each provider tried, and the tool text says so. With a single provider in the slot, no fallback occurs.

The fetch path in detail — dispatch order, the guard's address ranges, truncation internals — is in [tool internals](dev/tool-internals.md).

## `web_cached_content`

Registered only when `fetch.cache.enabled` is `true` and the fetch slot is enabled. Eligible successful `web_fetch` results then carry an opaque `details.contentId`; use it to page through the cached body or find passages without reading the whole page:

```ts
web_cached_content({
  contentId: string,
  offset?: number,     // character offset, default 0
  limit?: number,      // 1-50000, default 20000
  findText?: string,   // case-insensitive search; cannot combine with offset/limit
})
```

Cache entries live under `<agent-dir>/webbox/cache/content/` with directory mode `0700` and file mode `0600`. By default, entries expire after 60 minutes, and the cache holds at most 128 entries totaling 128 MiB. Credentials, cookies, original headers, errors, binary responses and guard-refused requests are never stored; fetches that use configured provider `target` headers are not cached. Pass `fresh: true` to `web_fetch` to bypass a cached hit and store the new result. `findText` returns at most 20 matches and sets `details.matchesTruncated` when more exist. Invalid or expired ids report `Cached content not found or expired: <id>`. Cache settings are in [configuration.md](configuration.md#content-cache).

## `web_answer`

Registered only when `provider.answer` names a provider, so an existing config gains no tool and no vendor spend. The provider searches the web on your behalf and returns a synthesized answer with the sources it cites.

```ts
web_answer({
  query: string,                             // required — the full question, not keywords
  provider?: "<configured-answer-provider>", // one call, another usable provider
})
```

There is no `max_results`: the provider decides how many sources to consult. Citations come back as a `Sources:` list; when nothing is cited, the body says `(no sources cited)`. An empty answer is a result, not an error: `No answer returned for "<query>".`

The built-in providers are `grok` (`XAI_API_KEY`) and `gemini` (`GEMINI_API_KEY`). You can also use a provider module of your own. Gemini cites Google redirect links, which its terms forbid shortening, so they are returned as received; Grok returns the cited URLs directly.

**Cost and trust.** Each call is a model call at the vendor, billed by the vendor, with a pinned default model (`grok-4.7` for Grok, `gemini-4-hydrogen` for Gemini). You can override it per provider with `options.<provider>.model` in the config file or the provider's environment variable (`XAI_ANSWER_MODEL`, `GEMINI_ANSWER_MODEL`); changing the model can change cost and behavior, and the model must support the vendor's web-search tool. The answer is unverified synthesis over pages the model chose: check key facts against the citations. A failing answer never falls back to another answer provider or to `web_search` — a paid call that failed is reported, not quietly retried elsewhere.

It throws when the provider's declared credential is missing, or when its API returns a non-2xx status (`Grok Answer API error (500)`).
