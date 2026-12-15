# Tools

`pi-webbox` registers `web_search` and `web_fetch`, and registers `web_answer` only when you enable it. Pick by what you need back:

| Tool         | Returns                                     | Use it for                                    |
| ------------ | ------------------------------------------- | --------------------------------------------- |
| `web_search` | titles, URLs and snippets                   | finding out what exists, and where            |
| `web_fetch`  | one page, as text, Markdown or the raw body | reading a page you or a search already found  |
| `web_answer` | a synthesized answer plus its sources       | a direct question you want answered, not read |

## `web_search`

Queries the provider configured for the `search` slot and returns titled results with URLs and snippets.

```ts
web_search({
  query: string,                    // required — natural-language query
  max_results?: number,             // 1-10, default 5
  provider?: "<configured-provider>", // one call, another usable provider
})
```

`max_results` is clamped rather than rejected: below `1` becomes `1`, above `10` becomes `10`, omitted becomes `5`. A query that matches nothing is a normal result — `No results found for "<query>".` — not an error.

The call fails when the provider's declared credential is missing (`Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.`), when `provider` names something that cannot search, or when the provider's API returns a non-2xx status with that status in the message.

## `web_fetch`

Reads one http/https URL through the provider configured for the `fetch` slot.

```ts
web_fetch({
  url: string,                              // required — http or https only
  format?: "text" | "markdown" | "raw",     // default "text"
  provider?: "<configured-fetch-provider>", // one call, another usable provider
})
```

| `format`         | An HTML page                                                                                 | Anything else    |
| ---------------- | -------------------------------------------------------------------------------------------- | ---------------- |
| `text` (default) | tags stripped, block structure kept as line breaks                                           | body as received |
| `markdown`       | converted to GitHub-flavoured Markdown, relative links made absolute, page furniture dropped | body as received |
| `raw`            | body as received                                                                             | body as received |

The built-in `http` provider does that conversion locally. A vendor extraction endpoint returns its own representation instead — Markdown, plain text or the page's HTML, depending on the vendor — and `details.contentType` says what actually came back. `details.title`, `details.truncation` and `details.fullOutputPath` describe the page; the full result envelope is in [tool internals](dev/tool-internals.md#result-envelopes).

Long bodies are truncated to 2000 lines / 50 KB. When that happens the complete body is written to a temp file, `details.fullOutputPath` names it, and the tool's text says exactly what was omitted and where the rest is:

```
[Content truncated: showing 64 of 988 lines (3.2 KB of 61.4 KB).
 924 lines (58.2 KB) omitted. Full content saved to: /tmp/pi-webbox-fetch-Xa0k/content.txt]
```

**Who fetches matters.** With `http` — the default — the page is retrieved locally and the host guard (private and loopback addresses, every redirect hop) applies. Naming a vendor hands the URL to that vendor instead: it fetches the page itself, bills the call, and decides what it may reach. `details.backend` reports which provider actually fetched.

`web_fetch` throws when the URL is invalid or not http/https, when `provider` names something that cannot fetch, when the host guard refuses the target, when the response is not 2xx, or when the content type is not textual (`text/*`, `+json`/`+xml`, the known textual `application/*` types; `application/pdf`, images, audio and video are refused). A vendor's own failure or an empty body surfaces as that vendor's error.

The fetch path in detail — dispatch order, the guard's address ranges, truncation internals — is in [tool internals](dev/tool-internals.md).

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
