# Providers

The providers `pi-webbox` ships with, what each one needs, and how to choose one per tool.

## The built-in providers

Each tool has its own provider, and configuring one slot never discards another provider's key — keys are stored per provider under `apiKeys.<name>`.

| Provider        | `provider` name | Key env var                                    | Sign up                                                                                                    | Capability                                     |
| --------------- | --------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Brave           | `brave`         | `BRAVE_SEARCH_API_KEY`                         | [brave.com/search/api](https://brave.com/search/api/)                                                      | search only                                    |
| DuckDuckGo      | `duckduckgo`    | — (keyless HTML endpoint)                      | —                                                                                                          | search only                                    |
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

A few names behave differently from the rest:

- **`duckduckgo`** takes no connection at all: it posts the query to DuckDuckGo's keyless HTML endpoint and parses the result rows. It is the default search provider. Because the endpoint is an HTML page rather than a documented API, it can rate-limit or change its markup. Use `headers.duckduckgo.api` to send a custom `User-Agent`, `Cookie` or other request header; those headers override the provider's defaults, while `headers.duckduckgo.target` is unused because this provider does not fetch pages:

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

- **`http`** takes no connection at all: it is the built-in plain-HTTP fetch provider, the fetch slot's default, and what the shared string form falls back to when the shared provider cannot fetch. It is never offered for search.
- **`grok` and `gemini`** answer; they return neither result rows nor page content. Their endpoints are fixed, so there is no base URL to configure. The answer slot is off unless the config names one of them, which is what registers `web_answer`.
- **`baidu`** is 百度搜索 served through the Qianfan platform, so its provider name and its credential's variable name differ (`QIANFAN_API_KEY`).
- **`minimax`** takes a Token Plan credential (`MINIMAX_CODE_PLAN_KEY`), not necessarily an ordinary model API key.
- **`kimi`, `zai` and `minimax`** serve their tool endpoints from regional hosts; their variables default to the international one. **`jina`** declares one URL per capability, because its search and reader services are separate. Firecrawl, FastCRW, SearXNG and Ollama take a URL because they can run on your own machine. All of these are listed with their defaults in [configuration.md](configuration.md#environment-variables) and covered in [self-hosted.md](self-hosted.md).

DeepSeek, Kimi, Z.AI and Doubao each expose their own search product; Baidu's is served through Qianfan. The provider id and the credential's variable name do not have to match.

A provider can also send headers you configure — an `api` set for its own endpoint, a `target` set for the pages it fetches — see [configuration.md](configuration.md#custom-request-headers).

Search filters are per-provider capabilities declared as metadata. Only providers with a reliable native field declare support: Brave, Tavily, Serper, SearXNG, Exa, Firecrawl and You.com support `recency`; Tavily, Exa, Firecrawl and You.com also support `include_domains` and `exclude_domains`. Calling `web_search` with a filter a provider does not declare fails before any request, rather than accepting the parameter and ignoring it. Custom providers can declare the same fields under `searchFeatures` — see [custom providers](dev/custom-providers.md).

Both `web_search` and `web_fetch` accept a single provider or an ordered provider list in their config slots. A list is a fallback chain: retryable failures and short local HTML extraction can try the next provider, while configuration, request, guard and cancellation errors are never swallowed. See [tools.md](tools.md#web_fetch) and [ADR 0007](adr/0007-provider-chains.md).

## Choosing a provider

`provider` in the config file is either a shared string or a per-slot object (see [ADR 0002](adr/0002-provider-selection-and-dispatch.md)):

```jsonc
{ "provider": "exa" }                       // shared choice: Exa searches AND fetches (never answers)
{ "provider": { "search": "brave",
                "fetch": "tavily",
                "answer": "grok" } }     // per slot: one key per capability

{ "provider": { "search": ["brave", "exa"],
                "fetch": ["http", "jina", "tavily"] } } // ordered fallback chains

{ "provider": { "search": "brave" } }       // fetch slot keeps its default (`http`)
{ "provider": { "search": "brave",
                "fetch": null } }           // fetch slot disabled
```

- **The slot** decides whether a tool exists: `search` registers `web_search`, `fetch` registers `web_fetch`, `answer` registers `web_answer`.
- **The provider** decides who executes, and must have that slot's capability. A list for `search` or `fetch` makes its first entry the primary and the rest fallbacks; `answer` accepts only a single provider name.
- **Omitted** fields take the slot's default: `search` → `duckduckgo`, `fetch` → `http`, `answer` → off. Only an explicit `null` disables a tool; `{}`, a blank string and a missing `provider` key all mean "each slot on its default". Every slot can be disabled, which leaves only `/webbox`.
- **The string form** speaks for search and fetch only. If the shared provider cannot fetch (Brave, DuckDuckGo, Perplexity, SearXNG), the fetch slot resolves to `http` at selection time, before any request. Answering spends a model call at the vendor, so nothing but an explicit `provider.answer` enables it.

A slot whose name is unknown, or lacks that slot's capability, is a slot error: `/webbox status` reports it as `invalid (<reason>)`, that tool is not registered, and the other slots are untouched. A provider list is validated the same way: empty lists, duplicate names and entries that cannot serve the slot are errors. The full error taxonomy is in [provider resolution](dev/provider-resolution.md#slot-errors).

## API keys

Resolved per provider, for the provider name that won above:

1. The environment variables the provider declares — `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, and so on. The list is in [configuration.md](configuration.md#environment-variables).
2. `apiKeys.<provider>` in the config file.

Values are trimmed, so an empty or whitespace-only variable counts as unset. There is **no cross-provider key fallback**: every provider in a chain uses its own key, and if a used provider declares a required key and nothing supplies it, the call throws before that provider runs —

```
Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.
```

That is deliberate: an agent can detect the misconfiguration instead of silently getting results from a backend it did not ask for.

## Base URLs

Only providers that declare one are ever asked for a URL — the self-hosted providers, the providers with regional hosts, and any module that declares one. Resolution is the variable (`SEARXNG_URL`, `JINA_READER_URL`, …), then `baseUrls.<provider>` in the config file, then the provider's declared default. A default counts as resolved, which is why SearXNG and Ollama work with no setup.

An unusable URL is never replaced by a lower tier: `/webbox` refuses to save one, `/webbox status` prints `base URL invalid (source: …)`, and the tool refuses to run that provider. The exact tier rules, including the per-capability form, are in [provider resolution](dev/provider-resolution.md#base-urls).

## Picker markers

In `/webbox config`, each slot lists its current provider first, then the row that turns the slot off (`None (disables web_search)`, `None (disables web_fetch)` or `None (disables web_answer)`), then every provider that can serve that slot. A provider whose declaration is satisfied is marked `(configured)`; one that is not says what it still needs — `(no API key)` or `(no base URL)` — judged for the slot it is offered for. A provider with no required connection (DuckDuckGo) or a declared default base URL (SearXNG, Ollama) shows as configured without setup. A single-to-many chain shows `— chain: primary → fallback`; re-selecting the current primary keeps the fallback tail, and `/webbox status` reports each fallback's readiness.

## Related

- [Configuration](configuration.md) — the config file, every key, `/webbox` and its report.
- [Tool reference](tools.md) — the per-call `provider` parameter.
- [Self-hosted backends](self-hosted.md) — SearXNG, Ollama, Firecrawl, FastCRW and the Jina reader.
- [Custom providers](dev/custom-providers.md) — adding a backend as a module.
