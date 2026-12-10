# Tool reference

Complete parameter schemas, result envelopes, and failure modes for the tools `pi-webbox` registers: `web_search` and `web_fetch`, plus `web_answer`, which exists only when the config enables it.

## `web_search`

Registered as tool name `web_search`, label `Web Search`. Queries the active search provider's API and returns titled results with URLs and snippets.

### Parameters

```ts
web_search({
  query: string,                    // required — natural-language query
  max_results?: number,             // 1-10, default 5
  provider?:                        // configured providers only; see below
    | "<configured-provider>",
})
```

`max_results` is **clamped**, not rejected: values below `1` become `1`, values above `10` become `10`, and an omitted value becomes `5`.

### Result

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
  }
}
```

When the provider returns zero results, the envelope collapses to `content: [{ type: "text", text: 'No results found for "<query>".' }]` with `details.resultCount = 0` and no `results` array.

### Throws

| Condition                    | Message shape                                                                                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Declared field is missing    | `Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.`                                                                                                                                  |
| Unknown provider name        | `Unknown web_search provider: "<name>". Valid providers: brave, tavily, serper, exa, youcom, jina, firecrawl, fastcrw, perplexity, kagi, parallel, linkup, searxng, ollama, deepseek, kimi, zai, baidu, doubao, minimax.` |
| Provider API returns non-2xx | vendor-specific, with the status code                                                                                                                                                                                     |

### Per-call `provider` override

The optional `provider` parameter routes a single call to a different configured backend without mutating persisted config and without a session restart. At tool registration, the schema exposes only search-capable providers whose declaration is satisfied, plus the provider configured for the `search` slot. The provider description identifies that provider and its source (`config` or `default`). Saving in `/webbox` re-registers the tool, so the list follows the saved configuration without a restart; when the save changes _which tools_ exist, a restart is required and the command says so. Environment-variable changes take effect on the next start.

The named provider must satisfy its own declaration — the override does **not** inherit the configured provider's credentials, and a missing field throws the `Provider "<name>" needs …` error rather than silently falling back, so the caller can detect the misconfiguration.

An override also short-circuits the configured provider entirely: a stale name in `provider.search` is neither read nor validated when an override is present. Full resolution is documented in [providers.md](providers.md#provider-selection).

Use it for provider comparison inside one session, or to retry against a second backend when the active one returns poor results.

## `web_fetch`

Registered as tool name `web_fetch`, label `Web Fetch`. Reads an http/https URL and returns its content in the requested `format`, using the provider configured for the `fetch` slot — there is no per-call provider parameter.

### Parameters

```ts
web_fetch({
  url: string,                              // required — http or https only
  format?: "text" | "markdown" | "raw",     // default "text"
})
```

`format` says how the body is represented:

| `format`         | HTML page                                                                                                                                   | Anything else    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `text` (default) | tags stripped, block structure kept as line breaks                                                                                          | body as received |
| `markdown`       | converted to GitHub-flavoured Markdown, relative links made absolute, navigation/footer/form elements dropped, tracking parameters stripped | body as received |
| `raw`            | body as received                                                                                                                            | body as received |

The conversion is `@mdream/js` and runs on the page fetcher, so it applies wherever the page is fetched here — the `http` provider and a module's `fetchPage()`. A vendor extraction endpoint returns what it produces: Firecrawl answers `raw` with the page's own HTML and every other format with its Markdown; FastCRW has a format for each — Markdown, plain text or the page's own HTML; Tavily asks its API for `markdown` or `text` accordingly; Serper has no HTML mode, so `raw` gets the page text — its least processed form — and Markdown is rendered only when asked for; Linkup answers `raw` with the page's own HTML when the page is HTML and its Markdown otherwise; Jina, You.com, Exa, Kagi, Parallel, Kimi, Z.AI and Ollama return their own representation — Markdown or plain text — whatever the call asked for. `details.contentType` reports which one came back.

### Result

```ts
{
  content: [{ type: "text", text: string }], // header block + body
  details: {
    url: string,
    title?: string,                 // <title> element, when present
    contentType?: string,
    contentLength?: number,         // from the Content-Length header
    truncation?: TruncationResult,  // present only when the body was truncated
    fullOutputPath?: string,        // temp file holding the un-truncated body
    preview?: {                     // the body's opening lines, for the TUI only
      lines: string[],              //   never the header or the footer
      omittedLines: number,         //   body lines past the preview
    },
  }
}
```

The text content is prefixed with a header block before the body:

```
**Fetched:** <url>
**Title:** <title>
**Content-Type:** <content-type>
```

### Dispatch order

`web_fetch` resolves the body through two steps, first hit wins:

1. **URL interceptors** — currently only the opt-in GitHub interceptor, which returns `null` for anything that isn't a github.com code URL. The chain is empty when the interceptor is disabled. See [github-interceptor.md](github-interceptor.md).
2. **The selected fetch provider** — either a vendor extraction endpoint (Tavily, Exa, You.com, Jina, Firecrawl, FastCRW, Kagi, Parallel, Linkup, Serper, Kimi, Z.AI, Ollama) or the built-in `http` provider, which is the HTTP pipeline plus the local text/Markdown conversion. The `http` provider needs no credentials, and it is the fetch slot's default.

There is no third branch. The provider owns the answer: a failure, a cancellation or an invalid response there is reported rather than retried against the target URL. Re-fetching on the user's behalf would issue a second request they never asked for, and would turn a provider's error message into a silent scrape.

A provider module can hand a page to that same pipeline with `fetchPage()`: the URL and `format` default to the call's and may be overridden per request, cancellation is always the call's `signal`, and the request carries the provider's configured `target` headers — see [custom-providers.md](custom-providers.md). Its own API calls go through `globalThis.fetch`, outside this path.

Headers configured for a provider under `headers.<provider>.target` are added to a page fetch — see [configuration.md](configuration.md#custom-request-headers).

`format` is a request, not a guarantee: the local pipeline always honours it, a vendor only where its API has the option. What was actually returned is in `details.contentType`.

### Truncation and spillover

Bodies are truncated to 2000 lines / 50 KB. When truncation occurs the **full** body is written to a temp file under `$TMPDIR/pi-webbox-fetch-XXXXXX/content.txt`, the path is recorded in `details.fullOutputPath`, and a footer is appended to the content telling the model exactly what was omitted:

```
[Content truncated: showing 64 of 988 lines (3.2 KB of 61.4 KB).
 924 lines (58.2 KB) omitted. Full content saved to: /tmp/pi-webbox-fetch-Xa0k/content.txt]
```

The model can then read the temp file to recover the rest.

### Host guard

`web_fetch` refuses a target in three places, before the corresponding network call:

1. **The URL itself**, before the provider is resolved: it must parse, be `http:`/`https:`, and not be a private/loopback literal or name.
2. **The resolved address**, before each request: the hostname is resolved and refused when any answer is private or is not an IP literal. The validated addresses are then the only ones the socket may connect to: each request gets its own undici `Agent` whose `connect.lookup` can answer with those addresses and nothing else, so the connection cannot land somewhere the guard never approved.
3. **Every redirect hop**, before that hop's request: redirects are followed manually (up to 5), so a public URL cannot bounce the request somewhere the guard would have refused.

| Class                              | Refused                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| Loopback / unspecified             | `localhost`, `*.localhost`, `*.local`, `0.0.0.0/8`, `127.0.0.0/8`, `::`, `::1`                |
| RFC 1918 / CGNAT                   | `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`                              |
| Link-local                         | `169.254.0.0/16` (including cloud metadata at `169.254.169.254`), `fe80::/10`                 |
| IPv6 unique, site-local, multicast | `fc00::/7`, `fec0::/10`, `ff00::/8`                                                           |
| IPv4-mapped IPv6                   | `::ffff:0:0/96` and `::/96` are judged by the IPv4 rules (so `[::ffff:a9fe:a9fe]` is refused) |
| Reserved / test ranges             | `192.0.0.0/24`, `198.18.0.0/15`, TEST-NET-1/2/3, `224.0.0.0/4`, `240.0.0.0/4`                 |

Refusals surface as `Refusing to fetch private/loopback address: <host>`, or `Refusing to fetch <host>: it resolves to a private address` when the name is the problem. The URL check runs **before** the interceptor chain, so a private host cannot bypass it via a github.com-shaped path.

Only the `http` provider (and a module's `fetchPage()` delegation) retrieves a URL locally, so three paths that fetch on your behalf are outside this guard by design:

- **Delegated fetches.** A full provider's `web_fetch` sends the URL to the vendor instead of retrieving it here: Jina, Firecrawl, Exa, Tavily, You.com, FastCRW, Kagi, Parallel, Linkup, Serper, Kimi, Z.AI, and Ollama (its local or cloud endpoint). What that vendor may reach is its decision, not this extension's.
- **The GitHub interceptor.** It talks to github.com through `gh`/`git` only, after the same URL guard has cleared the URL.
- **Provider base URLs.** `SEARXNG_URL`, `OLLAMA_HOST`, `JINA_SEARCH_URL` or `JINA_READER_URL` pointing at `http://localhost` is intentional: the guard covers URLs `web_fetch` retrieves on the model's behalf, not provider endpoints.

### Throws

`web_fetch` throws when:

- the URL is invalid, or its protocol is not http or https;
- the host is refused as private or loopback, or its name resolves to a private address;
- the response is not 2xx;
- the content type is outside the text allowlist — `text/*`, the `+json` / `+xml` suffixes, and the known textual `application/*` types. `image/`, `video/`, `audio/` and `application/pdf` are refused as examples.

Extraction providers additionally throw on an empty body or a vendor-level failure (for example Firecrawl `success: false`, Tavily `failed_results`).

## `web_answer`

Registered as tool name `web_answer`, label `Web Answer`, and only when `provider.answer` names a provider — a config written before this tool existed registers nothing new. The provider searches the web on your behalf and returns a synthesized answer with the sources it cites; a module under `~/.pi/agent/webbox/providers/` can serve it like the built-in `grok` and `gemini` do.

### Parameters

```ts
web_answer({
  query: string, // required — the full question, not keywords
});
```

There is no `max_results` and no per-call `provider`: the vendor decides how many sources to consult, and the slot decides who answers.

### Result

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

Citations are deduplicated by URL, in the order the vendor returned them, and a citation without a title is rendered as its bare URL. Gemini's `title` is the page's title. xAI documents Grok's as the citation's label — the number matching the inline `[[N]](url)` link in the answer text — and it is used as-is when the vendor sends it as a string, so a Sources line can read `- [2](https://…)`; a numeric or missing label renders as the bare URL. When the vendor cites nothing, the body says `(no sources cited)` rather than implying the answer is sourced.

An empty answer is a result, not an error: `No answer returned for "<query>".` with `citationCount: 0`. Vendors phrase refusals differently, so the envelope reports that nothing came back instead of classifying why.

### Cost and trust

Each call is a model call at the vendor, billed by the vendor, with the model this extension pins — `grok-4.7` for Grok and `gemini-4-hydrogen` for Gemini. Changing either takes an extension update; the model is not selectable per call and cannot be set in the config. The answer is unverified synthesis over pages the model chose, so it is input to check against the citations, not a fact the tool has established. The text content says so in its closing line.

Gemini's citations are Google's `vertexaisearch.cloud.google.com` redirect links. Google's terms forbid shortening or resolving them, so they are returned exactly as received; following one is what reaches the page. Grok returns the cited URLs directly.

### Throws

| Condition                    | Message shape                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| Declared field is missing    | `Provider "gemini" needs an API key (set GEMINI_API_KEY). Run /webbox config to configure it.` |
| Provider API returns non-2xx | `Grok Answer API error (500)`, `Gemini Answer API error (401)` — label, kind, status           |

A failing answer never falls back to another answer provider or to `web_search`: a paid call that failed is reported, not quietly retried elsewhere.
