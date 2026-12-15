# Provider resolution

The exact order in which the provider for a slot, its API key and its base URL are resolved, and how a misconfiguration is reported. The user-facing summary is in [providers.md](../providers.md).

## Which provider runs

Three tiers, first match wins:

1. **The `provider` parameter on one call.** Validated against the names that can serve that tool; an unknown name throws. When present, the slot is not consulted at all.
2. **The slot** — `search`, `fetch` or `answer`, which is what `/webbox config` writes.
3. **The slot's default**: `duckduckgo` for search, `http` for fetch; the answer slot has none.

The schema rule that decides whether the parameter is offered at all, and what the tool's own registration does with it, is in [tool-internals.md](tool-internals.md#per-call-provider-internals).

## The string form and its fallback

`"exa"` speaks for two slots, search and fetch. If the shared provider cannot fetch (Brave, DuckDuckGo, Perplexity, SearXNG), the fetch slot resolves to the built-in `http` provider — decided at selection time, before any request, and reported by `/webbox status` as `source: fallback`. Nothing else falls back:

- an unknown name is a slot error;
- a shared provider that cannot search (the built-in `http`) is a search-slot error while the fetch slot still uses it;
- a missing key, a provider failure, a cancellation or an invalid response are the provider's answer, never a reason to fetch the URL again.

Explicitly naming a provider that lacks the slot's capability is never silently substituted: only the string form's shared choice does that, because the string cannot express two different answers.

## Slot errors

`/webbox status` reports one line per slot with its source:

| Source     | Meaning                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------ |
| `config`   | the slot named this provider                                                                     |
| `default`  | nothing named the slot, so its default applies                                                   |
| `fallback` | what it fell back from — the string form's shared provider                                       |
| `disabled` | `disabled (set to null)` for an explicit `null`, `disabled (no default)` for a slot with nothing |
| `invalid`  | `invalid (<reason>)`: `Unknown provider: "bravo"`, `Provider "brave" cannot fetch`               |

A slot error affects that slot only: the tool is not registered and the other slots keep working.

A legal string the catalog cannot serve and a wrongly typed field fail at different layers. The first is a slot resolution — `invalid (<reason>)`, that tool not registered. Only the second reaches the config schema, which drops the whole `provider` key, so every slot falls back — `search` to `duckduckgo`, `fetch` to `http`, and `answer` to off, since it has no default (`{ "search": 123 }` is a typo, not a request to disable `web_search`).

## API keys

Resolved per provider, under whichever provider name won above. Two tiers:

1. **The environment variables the provider declares**, in the order it declares them: `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `EXA_API_KEY`, `YOUCOM_API_KEY` then `YDC_API_KEY`, `JINA_API_KEY`, `FIRECRAWL_API_KEY`, `FASTCRW_API_KEY` then `CRW_API_KEY`, `PERPLEXITY_API_KEY`, `KAGI_API_KEY`, `PARALLEL_API_KEY`, `LINKUP_API_KEY`, `OLLAMA_API_KEY`.
2. **`apiKeys.<provider>`** in the config file.

Every environment value is trimmed, so an empty or whitespace-only variable is treated as unset and resolution falls through to the next tier.

There is **no cross-provider fallback**, and no key is invented for a provider that does not declare one. If the resolved provider declares a required key and nothing supplies it, the call throws before the provider runs:

```
Provider "exa" needs an API key (set EXA_API_KEY). Run /webbox config to configure it.
```

That is deliberate — an agent can detect the misconfiguration instead of silently getting results from a backend it did not ask for.

## Base URLs

Only resolved for providers that declare one — and, for a provider that declares one per capability, only for the capability that declares it. Every other provider, and every capability without a declaration, gets no base URL at all.

1. The environment variables the declaration names — [configuration.md](../configuration.md#environment-variables) lists each variable, the provider it belongs to and its default.
2. `baseUrls.<provider>` in the config file: a string for a single-object declaration, or `{ search, fetch }` for a split one. A string answers every capability the declaration gives a URL to, so it is the form to use unless the two endpoints really are different instances — a per-capability object over a single-object declaration is not read.
3. The provider's declared default, per capability where the declaration is split. A default counts as resolved: a provider with one is usable without any setup.

The first non-empty value wins even when it is unusable, and that holds whether or not the field is required — `required` decides whether the field may be absent, not whether a broken value is acceptable. A value that is not an http(s) URL keeps its source and is reported as invalid: `/webbox` refuses to save one, the picker says `(no valid base URL)`, `/webbox status` prints `base URL invalid (source: …)`, and the tool refuses to run the provider. It does not fall through to the next tier: an endpoint typo must not silently activate a different server.

## One declaration, five readers

What each provider needs is declared once, next to it, as a `connection`. The resolver, the `/webbox config` prompts, the picker's readiness markers, `/webbox status` and the pre-call check all read that declaration, so they cannot disagree. A provider that declares no API key never receives one, and a provider that declares no base URL is never asked for one.

A provider module makes the same declaration; its shape is in [custom-providers.md](custom-providers.md#declaring-a-connection).
