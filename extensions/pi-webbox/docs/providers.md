# Providers and credential resolution

The providers `pi-webbox` ships with, what each one needs, and the exact order in which the provider for each slot, its API key, and its base URL are resolved.

## The twenty-three built-in providers

Each tool has its own provider. Configuring one slot never discards the other providers' keys — they are stored per provider under `apiKeys.<name>`.

| Provider        | `provider` name | Key env var                                    | Sign up                                                                                                    | Capability                                     |
| --------------- | --------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Brave           | `brave`         | `BRAVE_SEARCH_API_KEY`                         | [brave.com/search/api](https://brave.com/search/api/)                                                      | search only                                    |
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

Grok and Gemini answer; they return neither result rows nor page content. Both declare a key and no base URL — their endpoints are fixed — so `baseUrls` has nothing to resolve for them. The capability itself is configured like the other two: a provider that does declare a URL for `answer` is resolved, prompted and reported exactly as it is for `search` and `fetch`. The answer slot is off unless the config names one of them, which is what registers `web_answer`.

`http` takes no connection at all: it is the built-in plain-HTTP fetch provider (HTTP → text, Markdown or the raw body, as `format` asks), the fetch slot's default, and what a shared string falls back to when the shared provider cannot fetch. It is never offered for the search slot.

A provider can also send headers you configure — an `api` set for its own endpoint, a `target` set for the pages it fetches — see [configuration.md](configuration.md#custom-request-headers).

Firecrawl, Jina, SearXNG, Ollama and FastCRW also take a base URL because they talk to an instance you control; each one's variable and default are in [configuration.md](configuration.md#environment-variables). Firecrawl and FastCRW default to their hosted APIs, and pointing either variable at a self-hosted instance is what replaces it — those instances ignore the Bearer token they receive, so the key field still needs a value. All five are covered in [self-hosted.md](self-hosted.md).

DeepSeek, Kimi, Z.AI and Doubao each expose their own search product; Baidu's is 百度搜索, served through the Qianfan platform, so it keeps the provider name `baidu` while its key is a Qianfan API key (`QIANFAN_API_KEY`). The provider id and the credential's variable name do not have to match.

Kimi and Z.AI each declare a base URL because both platforms serve the same tool endpoints from two hosts: `https://api.moonshot.ai` and `https://api.moonshot.cn` for Kimi, `https://api.z.ai` and `https://open.bigmodel.cn` for Z.AI. Each variable defaults to the international host. MiniMax follows the same shape: `MINIMAX_BASE_URL` defaults to `https://api.minimax.io`, with `https://api.minimaxi.com` for the mainland. DeepSeek, Baidu and Doubao talk to one fixed host each and declare no URL.

MiniMax's search endpoint takes a Token Plan credential (`MINIMAX_CODE_PLAN_KEY`), not necessarily an ordinary model API key.

Jina's declaration is per capability, one URL per service: `JINA_SEARCH_URL` for `web_search` and `JINA_READER_URL` for `web_fetch`, each with its own declared default, both listed in [configuration.md](configuration.md#environment-variables). Each half reads only its own URL, so pointing one at another host leaves the other where it was. A provider whose endpoints share an instance declares a single object instead, which covers every capability it serves.

What each provider needs is declared once, next to it, as a `connection`; the resolver, the `/webbox config` prompts, the picker markers, `/webbox status` and the pre-call check all read that declaration. A provider that declares no API key never receives one, and a provider that declares no base URL is never asked for one.

## Provider selection

`provider` in the config file has two shapes with different jobs (see [ADR 0002](adr/0002-provider-selection-and-dispatch.md)):

```jsonc
{ "provider": "exa" }                       // shared choice: Exa searches AND fetches (never answers)
{ "provider": { "search": "brave",
                "fetch": "tavily",
                "answer": "grok" } }     // per slot: exactly these three

{ "provider": { "search": "brave" } }       // fetch slot keeps its default (`http`)
{ "provider": { "search": "brave",
                "fetch": null } }           // fetch slot disabled
```

Three concepts stay separate:

- **The slot** decides whether a tool exists. `search` registers `web_search`, `fetch` registers `web_fetch`, `answer` registers `web_answer`.
- **The provider** decides who executes. A name must have that slot's capability: search-capable for `search`, fetch-capable for `fetch`, answer-capable for `answer`.
- **`CustomFetchContext.fetchPage()`** lets a provider module run a page through the plain-HTTP pipeline without changing the selection. A module calling _its own_ API uses `globalThis.fetch` — the extension injects no HTTP client.

### The string form: a shared choice

`"exa"` means Exa for the two slots the string speaks for, search and fetch. If the shared provider cannot fetch (Brave, Perplexity, SearXNG), the fetch slot resolves to the built-in `http` provider — decided at selection time, before any request, and `/webbox status` reports it as `source: fallback`. Nothing else falls back:

- an unknown name is a slot error;
- a shared provider that cannot search (the built-in `http`) is a search-slot error while the fetch slot still uses it;
- a missing key, a provider failure, a cancellation or an invalid response are the provider's answer, never a reason to fetch the URL again.

### The object form: one choice per slot

| Field                                          | Meaning                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| omitted                                        | that slot's default: `search` → `brave`, `fetch` → `http`, `answer` → off |
| `null`                                         | the tool is not registered at all                                         |
| a name with the capability                     | that provider serves the slot                                             |
| a name that is unknown or lacks the capability | a slot error: reported, that tool not registered                          |

The string form is a search-and-fetch choice only: answering spends a model call at the vendor, so nothing but an explicit `provider.answer` enables it. A shared `"grok"` therefore registers no `web_answer`, and a shared name that cannot search is still just a search-slot error.

Only an explicit `null` disables a tool; `{}`, a blank string and a missing `provider` key all mean "each slot on its default". Every slot can be disabled: `{ "search": null, "fetch": null, "answer": null }` registers no tool but `/webbox`, which is always registered.

A slot error is reported by `/webbox status` as `invalid (<reason>)` and does not affect the other slots:

- `Unknown provider: "bravo"`
- `Provider "brave" cannot fetch`

Explicitly naming a provider that lacks the slot's capability is never silently substituted: only the string form's shared choice does that, because the string cannot express two different answers.

A legal string the catalog cannot serve and a wrongly typed field fail at different layers. The first is a slot resolution — `invalid (<reason>)` in `/webbox status`, that tool not registered, the other slots untouched. Only the second reaches the config schema, which drops the whole `provider` key, so every slot falls back — `search` to `brave`, `fetch` to `http`, and `answer` to off, since it has no default (`{ "search": 123 }` is a typo, not a request to disable `web_search`).

For `web_search`, the per-call `provider` parameter is the last tier:

1. **The `provider` parameter on a single `web_search` call.** Validated against the known names; an unknown name throws. When present, tier 2 is not consulted at all.
2. **The `search` slot**, which is what `/webbox config` writes.
3. **`brave`**, the built-in default for that slot.

`web_fetch` has no per-call parameter: it always uses the `fetch` slot.

`/webbox status` prints one line per slot — `search`, `fetch`, `answer` — with its source — `config`, `default`, `fallback` (naming what it fell back from), `disabled` or `invalid` — so you can see what is configured. The model-facing `web_search` schema uses the same resolution and labels its provider as the default; it exposes only search-capable providers that are set up, and it always includes the provider this session bound to `web_search` even when it is not ready — a missing key has to surface as an error from the tool that needs it, not as a silently narrower enum. SearXNG and Ollama are offered out of the box: their declarations are satisfied without setup.

An unknown per-call name throws:

```
Unknown web_search provider: "bravo". Valid providers: brave, tavily, serper, exa, youcom, jina, firecrawl, fastcrw, perplexity, kagi, parallel, linkup, searxng, ollama, deepseek, kimi, zai, baidu, doubao, minimax.
```

## API key

Resolved per provider, under whichever provider name won above. Two tiers, first match wins:

1. **The environment variables the provider declares**, in the order it declares them: `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `EXA_API_KEY`, `YOUCOM_API_KEY` then `YDC_API_KEY`, `JINA_API_KEY`, `FIRECRAWL_API_KEY`, `FASTCRW_API_KEY` then `CRW_API_KEY`, `PERPLEXITY_API_KEY`, `KAGI_API_KEY`, `PARALLEL_API_KEY`, `LINKUP_API_KEY`, `OLLAMA_API_KEY`.
2. **`apiKeys.<provider>`** in the config file.

Every environment value is trimmed, so an empty or whitespace-only variable is treated as unset and resolution falls through to the next tier.

There is **no cross-provider fallback**, and no key is invented for a provider that does not declare one. If the resolved provider declares a required key and nothing supplies it, the call throws before the provider runs:

```
Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.
```

That is deliberate — an agent can detect the misconfiguration instead of silently getting results from a backend it did not ask for.

## Base URL

Only resolved for providers that declare one — and, for a provider that declares one per capability, only for the capability that declares it. Every other provider, and every capability without a declaration, gets no base URL at all.

1. The environment variables the declaration names — [configuration.md](configuration.md#environment-variables) lists each variable, the provider it belongs to and its default.
2. `baseUrls.<provider>` in the config file: a string for a single-object declaration, or `{ search, fetch }` for a split one. A string answers every capability the declaration gives a URL to, so it is the form to use unless the two endpoints really are different instances — a per-capability object over a single-object declaration is not read.
3. The provider's declared default, per capability where the declaration is split. A default counts as resolved: a provider with one is usable without any setup.

The first non-empty value wins even when it is unusable, and that holds whether or not the field is required — `required` decides whether the field may be absent, not whether a broken value is acceptable. A value that is not an http(s) URL keeps its source and is reported as invalid — `/webbox` refuses to save one, the picker says `(no valid base URL)`, `/webbox status` prints `base URL invalid (source: …)`, and the tool refuses to run the provider. It does not fall through to the next tier: an endpoint typo must not silently activate a different server.

## Picker markers

Each slot prompt lists the provider that slot currently uses first, then a `(disabled)` row that turns the slot off, then every other provider. A provider whose declaration is satisfied is suffixed `(configured)`; one that is not says what it still needs, `(no API key)` or `(no base URL)`, judged for the slot it is being offered for. A declared default base URL counts, so SearXNG and Ollama show as configured until you configure something else.

## Related

- [custom-providers.md](custom-providers.md) — adding a backend as a module.
- [tools.md](tools.md) — the `provider` parameter and its effect on resolution.
- [configuration.md](configuration.md) — where the config file lives and what every key does.
- [self-hosted.md](self-hosted.md) — SearXNG, Ollama, Firecrawl, FastCRW and the Jina reader.
