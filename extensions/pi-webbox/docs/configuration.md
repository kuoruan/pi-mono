# Configuration reference

Where the config file lives, every key it accepts, how malformed values are handled, and the full `/webbox` command surface. `/webbox config` writes this file for you; editing it by hand works too, and [when a change lands](#when-a-change-lands) says what each key affects.

## File location

```
~/.pi/agent/webbox/config.json
```

The path is derived from Pi's agent directory, so `PI_CODING_AGENT_DIR` (or `pi --agent-dir <dir>`) moves it along with the rest of Pi's state: the file becomes `<agent-dir>/webbox/config.json`.

Two deliberate limits:

- **Global only.** There is no project-level layer. The file holds provider API keys, and a `<project>/.pi/` layer is a directory people commit. Set the provider's key environment variable instead when a per-project key is needed — environment variables already win over this file.
- **Not inside `extensions/`.** `<agent-dir>/extensions/` is Pi's extension discovery directory; a module dropped there can be executed by Pi itself. `webbox/` is not scanned, so nothing in it runs unless this extension loads it — which it does for `providers/`, on purpose. See [custom-providers.md](dev/custom-providers.md).

Adding `"$schema": "https://raw.githubusercontent.com/kuoruan/pi-mono/master/extensions/pi-webbox/schemas/config.schema.json"` gives editors completion and validation from [`schemas/config.schema.json`](../schemas/config.schema.json); the key is ignored at load.

The file is written with mode `0o600` (user read/write only). The chmod is best-effort: some filesystems ignore it, and it never gates whether the save succeeded. When the write itself fails, `/webbox` says so explicitly rather than claiming a save:

```
Failed to save web search config to ~/.pi/agent/webbox/config.json — disk write failed
```

## Keys

| Key                                                          | Type                                                     | Default                                                    | What it does                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`                                                   | `string \| { search?, fetch?, answer? }`                 | `search`: `"duckduckgo"`, `fetch`: `"http"`, `answer`: off | Backend per tool: a string is a shared choice (it never enables `answer`); an object names each slot, where an omitted field takes its default and `null` disables that tool — see [providers.md](providers.md#choosing-a-provider)                                                                         |
| `apiKeys`                                                    | `Record<string, string>`                                 | `{}`                                                       | Per-provider key map, keyed by provider name                                                                                                                                                                                                                                                                |
| `baseUrls`                                                   | `Record<string, string \| { search?, fetch?, answer? }>` | `{}`                                                       | Base URL per provider; only consulted for providers that declare one (`fastcrw`, `firecrawl`, `jina`, `kimi`, `minimax`, `ollama`, `searxng`, `zai`, or a module that does). A string answers every capability; the object form names each capability, for a provider whose endpoints are separate services |
| `headers`                                                    | `Record<string, { api?, target? }>`                      | `{}`                                                       | Per-provider request headers — see [Custom request headers](#custom-request-headers)                                                                                                                                                                                                                        |
| `guidance.search.promptSnippet`                              | string                                                   | `"Search the web for up-to-date information"`              | One-line description the model sees for `web_search`                                                                                                                                                                                                                                                        |
| `guidance.search.promptGuidelines`                           | string[]                                                 | 4 built-in lines                                           | Usage rules the model sees for `web_search`                                                                                                                                                                                                                                                                 |
| `guidance.fetch.promptSnippet`                               | string                                                   | `"Fetch and read content from a specific URL"`             | One-line description the model sees for `web_fetch`                                                                                                                                                                                                                                                         |
| `guidance.fetch.promptGuidelines`                            | string[]                                                 | 4 built-in lines                                           | Usage rules the model sees for `web_fetch`                                                                                                                                                                                                                                                                  |
| `guidance.search.description` / `guidance.fetch.description` | string                                                   | one built-in line per tool                                 | The tool's `description` — the paragraph the model reads before the parameters                                                                                                                                                                                                                              |
| `proxy`                                                      | `string \| { api?, fetch? }`                             | `"direct"` for both paths                                  | Where outbound requests go: `"direct"`, `"env"` for the standard proxy variables, or a proxy URL — see [Network and proxies](#network-and-proxies)                                                                                                                                                          |
| `interceptors.github`                                        | `boolean \| object`                                      | absent → disabled                                          | GitHub URL interceptor opt-in — see [github-interceptor.md](github-interceptor.md)                                                                                                                                                                                                                          |

Every key is optional, and unknown keys round-trip untouched — the file is never rewritten to drop fields it does not recognise.

## Custom request headers

Each provider can send extra headers, configured per provider and split by the request they belong to:

```json
{
  "headers": {
    "tavily": {
      "api": { "X-Integration": "acme" }
    },
    "http": {
      "target": {
        "*": { "X-Proxy-Token": "…" },
        "https://intranet.example.com": { "Cookie": "session=…" }
      }
    }
  }
}
```

- `api` — sent with that provider's own API requests (an adapter's endpoint, or a user module's own calls, which receive them as `creds.headers.api`).
- `target` — sent when the _page_ is fetched, by the built-in `http` provider or by a user module's `fetchPage()`. Keyed by origin (`scheme://host[:port]`, no path) or by `"*"`, which applies to every origin and is overridden per header by a matching origin entry. Either spelling of one origin — a trailing slash, an explicit `:443`, upper case — reaches the same entry.

The provider named for `target` is the one that fetches the page, which is not always the provider that searches: a shared `provider: "brave"` cannot fetch, so the fetch slot falls back to `http` and reads `headers.http.target` — `headers.brave.target` is accepted and reported, but never sent. A page answered by an interceptor (a GitHub URL) never enters the HTTP pipeline, so no `target` header is sent either.

A provider that never fetches a page has no use for one of the two: `http` has no endpoint of its own, so `headers.http.api` is read and validated but unused, and a vendor that never delegates has no use for `target`. Both are accepted rather than refused, since the same provider entry is also what a user module reads; `/webbox status` marks the half a built-in provider's requests cannot carry with `(not used by this provider)`.

The split keeps a credential where it belongs: an `api` header never reaches a page, and a `target` header never reaches a vendor's API. `"*"` is an explicit opt-in to send those headers to any URL the model asks for.

Headers are merged over what the client builds for itself, matching names case-insensitively — a configured `authorization` replaces the adapter's `Authorization` rather than adding a second value. A configured header that replaces an authentication header does **not** satisfy a declared `connection.apiKey`: the provider still reports the key as missing until it is set.

An entry that cannot be sent is dropped when it is read, and the rest still apply: the name must be an RFC 9110 field name and not one the transport owns (`host`, `content-length`, `connection`, `transfer-encoding`); the value may not contain CR or LF; both must be Latin-1; and one name may not appear twice in different case. `/webbox status` reports how many entries are in effect and how many were dropped — counts, never a name or a value.

Headers stop at an origin boundary: an `api` set stops applying at the first redirect hop that leaves the endpoint's origin, and a `target` set is re-resolved per hop, so a redirect only receives what is configured for the origin it lands on.

## Network and proxies

`proxy` decides where each path's requests go. The two paths are configured separately:

- `api` — a provider's own endpoint: the request that searches or scrapes.
- `fetch` — the built-in page pipeline: `web_fetch` through the `http` provider, and whatever `fetchPage()` a provider module calls.

Each takes one of three values:

| Value                 | Meaning                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"direct"` (default)  | No proxy.                                                                                                                                                                    |
| `"env"`               | The standard variables: `HTTPS_PROXY`/`https_proxy`, `HTTP_PROXY`/`http_proxy` and `NO_PROXY`/`no_proxy`. An HTTPS request uses `HTTPS_PROXY`, falling back to `HTTP_PROXY`. |
| `"http://proxy:8080"` | That proxy, with credentials in the URL's userinfo. `https://` is accepted too.                                                                                              |

A string applies to both paths:

```json
{ "proxy": "env" }
```

An object decides them separately, where an omitted field is `direct` and never the other path's choice:

```json
{ "proxy": { "api": "direct", "fetch": "http://proxy.corp:8080" } }
```

`NO_PROXY` applies in both proxying modes: an entry (`*`, a host, a `.suffix` or `*.suffix`, each optionally with a port) sends that request direct. A trailing dot is the same host, and an IPv6 literal goes in brackets (`[::1]`, `[::1]:8080`). CIDR entries and entries carrying a scheme (`http://example.com`) are not supported. Routing is decided per request and per redirect hop, so a redirect to an exempted host is fetched directly.

**What a proxied fetch gives up.** The page pipeline resolves a URL's addresses and pins the socket to the ones it validated. Through a proxy the proxy resolves the name, so that check would describe a request nobody makes: a proxied hop is still checked for protocol, credentials and private _literals_, but a name that resolves to a private address reaches whatever the proxy can reach. `/webbox status` reports this, and `fetch` stays `direct` unless you configure otherwise.

**Misconfiguration fails closed.** A value that is not `direct`, `env` or an http(s) URL makes that path's requests fail with `Proxy is misconfigured: …` — it is never quietly treated as `direct`. That includes a value of the wrong type and an object with a key other than `api` or `fetch`: `proxy` is the one key the config schema does not type, so a typo reaches the resolver and fails instead of being dropped as a schema violation would be. A proxy URL is never part of the message, since it can carry credentials. A proxy that cannot be reached fails the request rather than falling back to a direct connection.

**Not supported**: operating-system proxy settings (Windows registry, macOS network settings, GNOME), PAC files, `ALL_PROXY`, and SOCKS proxies.

**Not routed here**: the extension installs no global `fetch` dispatcher, so `git` and `gh` keep their own proxy configuration, and a provider module's own requests are its own. A `direct` api path runs on the host's `fetch` and therefore inherits a proxy the host process enabled for it (Node started with `NODE_USE_ENV_PROXY=1`, for instance); with `api: "env"` the extension decides instead.

## Failure behaviour

When the file is missing, is not valid JSON, or is a directory, the whole file degrades to an empty config rather than crashing the session. A schema violation degrades per field: only the offending paths are dropped for the session (an empty config remains the floor when nothing salvageable is left).

Guidance validation is independently fail-soft: an empty string, a wrong type, or an empty array in any `promptSnippet` / `promptGuidelines` / `description` field silently falls back to the built-in default for that field alone. The other fields are unaffected.

## When a change lands

| You changed                    | Takes effect                                     |
| ------------------------------ | ------------------------------------------------ |
| `provider`, `apiKeys`, headers | the next tool call (`api` proxy too)             |
| `fetch` proxy                  | the next extension load — the next session start |
| `guidance`, `interceptors`     | the next Pi session start                        |

`/webbox status` prints `in effect now:` and `on next load:` when the file and the running session disagree.

## Executor guidance overrides

`promptSnippet` and `promptGuidelines` control what the model is told about each tool. Only two slots take overrides: `guidance.search` and `guidance.fetch`. `web_answer` always ships its built-in snippet, guidelines and description — a `guidance.answer` key is not read.

```json
{
  "provider": "exa",
  "apiKeys": {
    "exa": "sk-...",
    "brave": "sk-..."
  },
  "interceptors": {
    "github": true
  },
  "guidance": {
    "search": {
      "promptSnippet": "Search the web for current docs and library versions",
      "promptGuidelines": [
        "Only call web_search when training-data answers may be stale.",
        "Always include a Sources: section with markdown hyperlinks."
      ]
    },
    "fetch": {
      "promptSnippet": "Fetch a specific URL and read its content"
    }
  }
}
```

Each field is independent: omit one and its built-in default is kept.

## `/webbox`

| Command             | What it does                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `/webbox`           | Each tool's provider, the config path, and the command list. Read-only                    |
| `/webbox status`    | The full report — see below                                                               |
| `/webbox config`    | Pick a provider per tool and enter its fields                                             |
| `/webbox providers` | Every provider this load can offer: its capabilities, and what its connection still needs |
| `/webbox help`      | The command list and when a save takes effect                                             |

Only `config` ever changes anything; the other four read and report. `config` is also the only one that needs a dialog, so without one it says so. Their output travels through the command notification channel, which non-interactive sessions have nowhere to show. An unknown subcommand, or an argument a subcommand does not take, prints the usage line and stops there — a typo never starts a configuration flow.

### `/webbox config`

Asks for a provider per tool — search, then fetch, then answer. Each prompt lists the slot's current provider first, then the row that turns it off (`None (disables web_search)`, `None (disables web_fetch)` or `None (disables web_answer)`), then the rest, and lists only providers that can serve that slot (so the built-in `http` provider is what "fetch" offers for plain HTTP). A provider is marked `(configured)` when its declaration is satisfied, or with what it still needs (`(no API key)`, `(no base URL)`) otherwise; pressing Enter keeps the current value. Picking the same provider for several slots asks for its fields once.

What it then asks for comes from the provider's declaration, in this order: base URL, then API key. Three answers are distinct — **empty** keeps the stored value, **a single `-`** clears it, and **cancelling** (Esc) abandons the save; each prompt's title states what leaving it empty does. A field whose value comes from an environment variable is reported instead of asked for, because a value typed here would be shadowed by that variable. A provider whose required field is still missing is saved anyway with an error line naming it; the tool reports the same gap before it calls the provider.

Disabling every slot is allowed: the save writes `{"search": null, "fetch": null, "answer": null}`, no tool is registered on the next load, and `/webbox config` is the only way back. Only an explicit `null` disables a slot; an omitted field means "default" (and the answer slot's default is off), which is why `/webbox config` always writes all three.

A save that would change the registered tool set cannot unregister anything, so `/webbox` says so instead of pretending:

```
Saved: search = Tavily, fetch = disabled to ~/.pi/agent/webbox/config.json. Restart Pi for the tool set to change
```

Without an interactive session it reports that it needs one, and points at `/webbox status`.

### `/webbox status`

Prints the resolved configuration without changing anything:

- the config file path in use
- one line per tool: its provider and the tier that decided it — `config`, `default`, or `fallback` with the name it fell back from — or `disabled (set to null)` / `disabled (no default)` / `invalid (<reason>)` when no provider serves it. `set to null` is a `null` in the file; `no default` is a slot nothing named and no default fills, which is only the answer slot
- `in effect now:` and `on next load:` lines when the file and this session disagree — a save that changes which tools exist, or an edit made outside `/webbox`, only lands on the next load. Each line reads `search = <provider>, fetch = <provider>, answer = <provider>`, with `(not registered)` for a tool this session does not have
- which provider modules were skipped, and why
- one line per provider that declares a connection: its API key and base URL as resolved, each with the tier that supplied it (`env`, `config`, `default` or `unset`), plus the fields it is still missing. A key is shown as its first four characters, `...`, last four; 12 characters or fewer are masked whole as `***`. A base URL is reported as a state — `set`, `unset` or `invalid` — never as the value, which can carry credentials in its userinfo or query string
- for a provider with configured [custom request headers](#custom-request-headers): `headers <n> api, <n> target origin(s)`, plus `<n> dropped` for entries that failed validation — counts only, never a name or a value. A provider that declares no connection still gets this line when it has headers, so `headers.http.target` is visible
- a `URL interceptors:` block reporting the GitHub interceptor's state
- a `network:` block giving each path's proxy setting: the source it came from (`direct`, the environment variable names, or `config`) and, for a path that can proxy, that proxied hops skip the address checks. A proxy URL is never printed — it can carry credentials

## Environment variables

| Variable                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Default                     | Effect                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------- |
| `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `EXA_API_KEY`, `YOUCOM_API_KEY` (or `YDC_API_KEY`), `JINA_API_KEY`, `FIRECRAWL_API_KEY`, `PERPLEXITY_API_KEY`, `KAGI_API_KEY`, `PARALLEL_API_KEY`, `LINKUP_API_KEY`, `OLLAMA_API_KEY`, `FASTCRW_API_KEY` (or `CRW_API_KEY`), `DEEPSEEK_API_KEY`, `MOONSHOT_API_KEY`, `ZAI_API_KEY`, `QIANFAN_API_KEY`, `DOUBAO_API_KEY`, `MINIMAX_CODE_PLAN_KEY` (or `MINIMAX_API_KEY`), `XAI_API_KEY`, `GEMINI_API_KEY` | —                           | Per-provider keys; win over `apiKeys.<provider>`                                          |
| `SEARXNG_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `http://localhost:8080`     | SearXNG's base URL; wins over `baseUrls.searxng`                                          |
| `OLLAMA_HOST`                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `http://localhost:11434`    | Ollama's base URL; wins over `baseUrls.ollama`                                            |
| `JINA_SEARCH_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `https://s.jina.ai`         | Jina's `web_search` half; wins over `baseUrls.jina.search`                                |
| `JINA_READER_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `https://r.jina.ai`         | Jina's `web_fetch` half; wins over `baseUrls.jina.fetch`                                  |
| `FASTCRW_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `https://api.fastcrw.com`   | FastCRW's base URL; wins over `baseUrls.fastcrw`                                          |
| `FIRECRAWL_API_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `https://api.firecrawl.dev` | Firecrawl's base URL; wins over `baseUrls.firecrawl`                                      |
| `KIMI_BASE_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `https://api.moonshot.ai`   | Kimi's regional host (`.ai` or `.cn`); wins over `baseUrls.kimi`                          |
| `ZAI_BASE_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `https://api.z.ai`          | Z.AI's regional host (`api.z.ai` or `open.bigmodel.cn`); wins over `baseUrls.zai`         |
| `MINIMAX_BASE_URL`                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `https://api.minimax.io`    | MiniMax's regional host (`.io` or `.com`); wins over `baseUrls.minimax`                   |
| `GITHUB_TOKEN`                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —                           | Read only to display it masked in `/webbox status`; GitHub auth itself flows through `gh` |

All values are trimmed, so an empty or whitespace-only variable counts as unset. A `Default` applies when neither the variable nor `baseUrls.<provider>` supplies a value. The tier order behind these, and what an unusable value does, is in [provider resolution](dev/provider-resolution.md).
