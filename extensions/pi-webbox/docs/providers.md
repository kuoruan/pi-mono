# Providers

The built-in providers `pi-webbox` ships with, what each requires, and how to choose one per tool.

## Built-in providers

Each tool has its own provider, and configuring one slot never discards another provider's key; keys are stored per provider under `apiKeys.<name>`.

| Provider        | `provider` name | Key env var                                    | Sign up                                                                                                    | Capability                                     |
| --------------- | --------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Brave           | `brave`         | `BRAVE_SEARCH_API_KEY`                         | [brave.com/search/api](https://brave.com/search/api/)                                                      | search only                                    |
| DuckDuckGo      | `duckduckgo`    | — (keyless HTML endpoint)                      | —                                                                                                          | search only                                    |
| Mwmbl           | `mwmbl`         | `MWMBL_API_KEY` (optional)                     | [developer.mwmbl.org](https://developer.mwmbl.org/)                                                        | search only                                    |
| Tavily          | `tavily`        | `TAVILY_API_KEY`                               | [tavily.com](https://tavily.com)                                                                           | search and fetch (text or Markdown)            |
| Serper          | `serper`        | `SERPER_API_KEY`                               | [serper.dev](https://serper.dev)                                                                           | search and fetch (text or Markdown)            |
| Exa             | `exa`           | `EXA_API_KEY`                                  | [exa.ai](https://exa.ai)                                                                                   | search and fetch (plain text)                  |
| You.com         | `youcom`        | `YOUCOM_API_KEY` (or `YDC_API_KEY`)            | [you.com](https://you.com)                                                                                 | search and fetch (Markdown)                    |
| Jina            | `jina`          | `JINA_API_KEY`                                 | [jina.ai/reader](https://jina.ai/reader)                                                                   | search and fetch (Markdown)                    |
| Firecrawl       | `firecrawl`     | `FIRECRAWL_API_KEY`                            | [firecrawl.dev](https://firecrawl.dev)                                                                     | search and fetch (Markdown or page HTML)       |
| FastCRW         | `fastcrw`       | `FASTCRW_API_KEY` (or `CRW_API_KEY`)           | [fastcrw.com](https://fastcrw.com)                                                                         | search and fetch (text, Markdown or page HTML) |
| Perplexity      | `perplexity`    | `PERPLEXITY_API_KEY`                           | [docs.perplexity.ai](https://docs.perplexity.ai/)                                                          | search only                                    |
| Kagi            | `kagi`          | `KAGI_API_KEY`                                 | [kagi.com/api/pricing](https://kagi.com/api/pricing)                                                       | search and fetch (Markdown)                    |
| Parallel        | `parallel`      | `PARALLEL_API_KEY`                             | [platform.parallel.ai](https://platform.parallel.ai)                                                       | search and fetch (Markdown)                    |
| Linkup          | `linkup`        | `LINKUP_API_KEY`                               | [linkup.so](https://www.linkup.so)                                                                         | search and fetch (Markdown or page HTML)       |
| SearXNG         | `searxng`       | — (no built-in auth)                           | self-hosted — see [self-hosted.md](self-hosted.md)                                                         | search only                                    |
| Ollama          | `ollama`        | `OLLAMA_API_KEY` (optional locally)            | local or [ollama.com](https://ollama.com)                                                                  | search and fetch (plain text)                  |
| DeepSeek        | `deepseek`      | `DEEPSEEK_API_KEY`                             | [api-docs.deepseek.com](https://api-docs.deepseek.com)                                                     | search only                                    |
| Kimi            | `kimi`          | `MOONSHOT_API_KEY`                             | [platform.kimi.com](https://platform.kimi.com)                                                             | search and fetch (Markdown)                    |
| Z.AI            | `zai`           | `ZAI_API_KEY`                                  | [docs.z.ai](https://docs.z.ai)                                                                             | search and fetch (Markdown)                    |
| Baidu (Qianfan) | `baidu`         | `QIANFAN_API_KEY`                              | [cloud.baidu.com/doc/qianfan-api](https://cloud.baidu.com/doc/qianfan-api/s/Wmbq4z7e5)                     | search only                                    |
| Doubao          | `doubao`        | `DOUBAO_API_KEY`                               | [volcengine.com/docs/networked-search](https://docs.volcengine.com/docs/networked-search/networked-search) | search only                                    |
| MiniMax         | `minimax`       | `MINIMAX_CODE_PLAN_KEY` (or `MINIMAX_API_KEY`) | [platform.minimax.io](https://platform.minimax.io)                                                         | search only                                    |
| Grok            | `grok`          | `XAI_API_KEY`                                  | [docs.x.ai](https://docs.x.ai)                                                                             | answer only                                    |
| Gemini          | `gemini`        | `GEMINI_API_KEY`                               | [ai.google.dev](https://ai.google.dev/gemini-api/docs/google-search)                                       | answer only                                    |
| Built-in HTTP   | `http`          | —                                              | —                                                                                                          | fetch only                                     |

Some providers need a closer look:

- **`duckduckgo`** declares no connection: it posts the query to DuckDuckGo's keyless HTML endpoint and parses the result rows. It is the default search provider. Because the endpoint is an HTML page rather than a documented API, it can rate-limit requests or change its markup. Use `headers.duckduckgo.api` to send a custom `User-Agent`, `Cookie` or other request header; those headers override the provider's defaults, while `headers.duckduckgo.target` is unused because this provider does not fetch pages:

  ```json
  {
    "headers": {
      "duckduckgo": {
        "api": {
          "User-Agent": "Mozilla/5.0 ...",
          "Cookie": "session=…"
        }
      }
    }
  }
  ```

- **`mwmbl`** is a keyless, independent search index. Calls work without a key; `MWMBL_API_KEY` or `apiKeys.mwmbl` is optional and raises the free quota. Anonymous use is limited per IP to 1,000 requests/month at 1 request/second, while a free key raises the quota to 2,000 requests/month. It supports plain web search only (no recency, domain, language or region filters). Review its usage terms and attribution guidance at [developer.mwmbl.org](https://developer.mwmbl.org/). Mwmbl is also open source: set `MWMBL_URL` or `baseUrls.mwmbl` to point at a self-hosted instance; the provider uses its declared default (`https://api.mwmbl.org`) otherwise and calls `<baseUrl>/api/v2/search/`.
- **`http`** declares no connection: it is the built-in plain-HTTP fetch provider, the fetch slot's default, and what the shared string form falls back to when the shared provider cannot fetch. It is never offered for search.
- **`grok` and `gemini`** answer only; they return neither result rows nor page content. Their endpoints are fixed, so there is no base URL to configure, but their `model` option can be changed through `options.<provider>.model` or the `XAI_ANSWER_MODEL` / `GEMINI_ANSWER_MODEL` environment variable. The answer slot stays off unless the config names one of them, which is what registers `web_answer`.
- **`baidu`** is 百度搜索 served through the Qianfan platform, so its provider name and its credential's variable name differ (`QIANFAN_API_KEY`).
- **`minimax`** takes a Token Plan credential (`MINIMAX_CODE_PLAN_KEY`), not necessarily an ordinary model API key.
- **`kimi`, `zai` and `minimax`** serve their tool endpoints from regional hosts; their variables default to the international one. **`jina`** declares one URL per capability, because its search and reader services are separate. Firecrawl, FastCRW, SearXNG and Ollama take a URL because they can run on your own machine. All of these are listed with their defaults in [configuration.md](configuration.md#environment-variables) and covered in [self-hosted.md](self-hosted.md).

DeepSeek, Kimi, Z.AI and Doubao each expose a search API of their own; Baidu's runs on Qianfan. Provider names and credential variable names do not always match; the table above lists the variables.

A provider can also send headers you configure — an `api` set for its own endpoint, a `target` set for the pages it fetches — see [configuration.md](configuration.md#custom-request-headers).

Search filters are per-provider capabilities declared as metadata. Only providers with a reliable native field declare support:

- `recency`: Brave, Tavily, Serper, SearXNG, Exa, Firecrawl, You.com, FastCRW, Perplexity, Parallel, Linkup, Kagi, Baidu, Doubao, and Kimi.
- `include_domains`: Tavily, Exa, Firecrawl, You.com, FastCRW, Perplexity, Parallel, Linkup, Baidu, Doubao, Jina, and Kimi.
- `exclude_domains`: Tavily, Exa, Firecrawl, You.com, FastCRW, Perplexity, Parallel, Linkup, Baidu, and Doubao.
- `language`: Brave, Serper, SearXNG, Jina, Perplexity, You.com, and FastCRW.
- `region`: Brave, Serper, Jina, Perplexity, You.com, Firecrawl, Parallel, and Kagi.

Calling `web_search` with a filter a provider does not declare fails before any request, rather than accepting the parameter and ignoring it. Provider modules declare the same fields on their search operation — see [provider modules](dev/custom-providers.md).

Both `web_search` and `web_fetch` accept a single provider or an ordered provider list in their config slots. A list is a fallback chain: retryable failures, provider errors, and short local HTML extraction can try the next provider, while configuration, request, guard and cancellation errors are never swallowed. A multi-URL `web_fetch` call batches automatically where the adapter declares a verified multi-URL limit, with no separate configuration switch; Tavily Extract is the first such adapter. See [tools.md](tools.md#web_fetch), [native batching](dev/native-batching.md) and [ADR 0007](adr/0007-provider-chains.md).

## Choosing a provider

`provider` in the config file is either a shared string or a per-slot object (see [ADR 0002](adr/0002-provider-selection-and-dispatch.md)):

```jsonc
{ "provider": "exa" }                       // shared choice: Exa searches and fetches; answer stays off
{ "provider": { "search": "brave",
                "fetch": "tavily",
                "answer": "grok" } }     // per slot: one key per capability

{ "provider": { "search": ["brave", "exa"],
                "fetch": ["http", "jina", "tavily"] } } // ordered fallback chains

{ "provider": { "search": "brave" } }       // fetch slot keeps its default (`http`)
{ "provider": { "search": "brave",
                "fetch": null } }           // fetch slot disabled
```

- **The slot** decides whether a tool is registered: `search` registers `web_search`, `fetch` registers `web_fetch`, and `answer` registers `web_answer`.
- **The provider** decides who executes and must have that slot's capability. A list for `search` or `fetch` makes its first entry the primary and the rest fallbacks; `answer` accepts only a single provider name.
- **Omitted** fields take the slot's default: `search` → `duckduckgo`, `fetch` → `http`, `answer` → off. Only an explicit `null` disables a tool; `{}`, a blank string and a missing `provider` key all mean "each slot on its default". Every slot can be disabled, which leaves only `/webbox`.
- **The string form** covers search and fetch only. If the shared provider cannot fetch (Brave, DuckDuckGo, Mwmbl, Perplexity, SearXNG), the fetch slot resolves to `http` at selection time, before any request. Answering spends a model call at the vendor, so only an explicit `provider.answer` enables it.

A slot whose name is unknown, or whose provider lacks that slot's capability, becomes an `invalid (<reason>)` slot error: `/webbox status` reports it, that tool is not registered, and the other slots are unaffected. A provider list is validated the same way: empty lists, duplicate names and entries that cannot serve the slot are errors. The full error taxonomy is in [provider resolution](dev/provider-resolution.md#slot-errors).

## API keys

Resolved per provider, for the provider name that won above:

1. The environment variables the provider declares — `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, and so on. The list is in [configuration.md](configuration.md#environment-variables).
2. `apiKeys.<provider>` in the config file.

Values are trimmed, so an empty or whitespace-only variable counts as unset. There is **no cross-provider key fallback**: every provider in a chain uses its own key, and if a used provider declares a required key and nothing supplies it, the call throws before that provider runs —

```
Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.
```

That is deliberate: an agent can detect the misconfiguration instead of silently getting results from a provider it did not ask for.

## Base URLs

Only providers that declare a base URL are ever asked for one: self-hosted providers, providers with regional hosts, and any module that declares one. Resolution checks the variable (`SEARXNG_URL`, `JINA_READER_URL`, …), then `baseUrls.<provider>` in the config file, then the provider's declared default. A default counts as resolved, which is why SearXNG and local Ollama work without setup.

An unusable URL is never replaced by a lower tier: `/webbox config` refuses to save one, `/webbox status` prints `base URL invalid (source: …)`, and the tool refuses to run that provider. The exact tier rules, including the per-capability form, are in [provider resolution](dev/provider-resolution.md#base-urls).

## Provider options

A provider may declare string options with optional environment variables and a default. The built-in `grok` and `gemini` answer providers declare `model` so you can choose which vendor model answers `web_answer`. Resolution is the provider's environment variable, then `options.<provider>.<option>` in the config file, then the declared default; only declared options are passed to the provider. See [configuration.md](configuration.md#provider-options) and [provider resolution](dev/provider-resolution.md#provider-options).

## Picker markers

In `/webbox config`, each slot lists its current provider first, then the row that turns the slot off (`None (disables web_search)`, `None (disables web_fetch)` or `None (disables web_answer)`), then every provider that can serve that slot. A provider whose declaration is satisfied is marked `(configured)`; one that is not says what it still needs — `(no API key)`, `(no base URL)` or `(no valid base URL)` — judged for the slot it is offered for. A provider with no required connection (DuckDuckGo) or a declared default base URL (Mwmbl, SearXNG, Ollama) shows as configured without setup. A single-to-many chain shows `— chain: primary → fallback`; re-selecting the current primary keeps the fallback tail, and `/webbox status` reports each fallback's readiness.

## Related

- [Configuration](configuration.md) — the config file, every key, `/webbox` and its report.
- [Tool reference](tools.md) — the per-call `provider` parameter.
- [Self-hosted providers](self-hosted.md) — SearXNG, Ollama, Firecrawl, FastCRW and the Jina reader.
- [Provider modules](dev/custom-providers.md) — adding a provider as a module.
