# Configuration reference

Where the config file lives, every key it accepts, how malformed values are handled, and the full `/webbox` command surface. `/webbox config` writes this file for you; editing it by hand works too, and [when a change lands](#when-a-change-lands) says what each key affects.

## File location

```
~/.pi/agent/webbox/config.json
```

The path is derived from Pi's agent directory, so `PI_CODING_AGENT_DIR` (or `pi --agent-dir <dir>`) moves it along with the rest of Pi's state: the file becomes `<agent-dir>/webbox/config.json`.

Deliberate limits:

- **Global only.** There is no project-level layer. The file holds provider API keys, and a `<project>/.pi/` layer is a directory people commit. Set the provider's key environment variable instead when a per-project key is needed — environment variables already win over this file.
- **Not inside `extensions/`.** `<agent-dir>/extensions/` is Pi's extension discovery directory; a module dropped there can be executed by Pi itself. `webbox/` is not scanned, so nothing in it runs unless this extension loads it. That includes `providers/`, which is loaded intentionally; see [custom-providers.md](dev/custom-providers.md).

Adding `"$schema": "https://raw.githubusercontent.com/kuoruan/pi-mono/master/extensions/pi-webbox/schemas/config.schema.json"` gives editors completion and validation from [`schemas/config.schema.json`](../schemas/config.schema.json); the key is ignored at load.

The file is written with mode `0o600` (user read/write only). The chmod is best-effort: some filesystems ignore it, and it never decides whether the save succeeded. When the write itself fails, `/webbox` says so explicitly instead of claiming a save succeeded:

```
Failed to save web tools config to ~/.pi/agent/webbox/config.json — the file could not be written
```

## Keys

| Key                                                          | Type                                                     | Default                                                    | What it does                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`                                                   | `string \| { search?, fetch?, answer? }`                 | `search`: `"duckduckgo"`, `fetch`: `"http"`, `answer`: off | Provider per tool: a string is a shared choice (it never enables `answer`); an object names each slot, where an omitted field takes its default and `null` disables that tool. `search` and `fetch` also accept an ordered provider list — see [providers.md](providers.md#choosing-a-provider)                      |
| `apiKeys`                                                    | `Record<string, string>`                                 | `{}`                                                       | Per-provider key map, keyed by provider name                                                                                                                                                                                                                                                                         |
| `baseUrls`                                                   | `Record<string, string \| { search?, fetch?, answer? }>` | `{}`                                                       | Base URL per provider; only consulted for providers that declare one (`fastcrw`, `firecrawl`, `jina`, `kimi`, `minimax`, `mwmbl`, `ollama`, `searxng`, `zai`, or a module that does). A string answers every capability; the object form names each capability, for a provider whose endpoints are separate services |
| `headers`                                                    | `Record<string, { api?, target? }>`                      | `{}`                                                       | Per-provider request headers — see [Custom request headers](#custom-request-headers)                                                                                                                                                                                                                                 |
| `options`                                                    | `Record<string, Record<string, string>>`                 | `{}`                                                       | Per-provider string options, such as `options.grok.model` or `options.gemini.model` — see [Provider options](#provider-options)                                                                                                                                                                                      |
| `guidance.search.promptSnippet`                              | string                                                   | `"Search the web for up-to-date information"`              | One-line description the model sees for `web_search`                                                                                                                                                                                                                                                                 |
| `guidance.search.promptGuidelines`                           | string[]                                                 | built-in defaults                                          | Usage rules the model sees for `web_search`                                                                                                                                                                                                                                                                          |
| `guidance.fetch.promptSnippet`                               | string                                                   | `"Fetch and read content from a specific URL"`             | One-line description the model sees for `web_fetch`                                                                                                                                                                                                                                                                  |
| `guidance.fetch.promptGuidelines`                            | string[]                                                 | built-in defaults                                          | Usage rules the model sees for `web_fetch`                                                                                                                                                                                                                                                                           |
| `guidance.search.description` / `guidance.fetch.description` | string                                                   | one built-in line per tool                                 | The tool's `description` — the paragraph the model reads before the parameters                                                                                                                                                                                                                                       |
| `proxy`                                                      | `string \| { api?, fetch? }`                             | `"direct"` for every path                                  | Where outbound requests go: `"direct"`, `"env"` for the standard proxy variables, or a proxy URL — see [Network and proxies](#network-and-proxies)                                                                                                                                                                   |
| `interceptors.github`                                        | `boolean \| object`                                      | absent → disabled                                          | GitHub URL interceptor opt-in — see [github-interceptor.md](github-interceptor.md)                                                                                                                                                                                                                                   |
| `fetch.maxDownloadSize`                                      | `number \| string`                                       | `20971520` (20 MiB)                                        | Maximum size one local download may read; accepts bytes or human-readable sizes such as `"10MB"`, `"1.5 MiB"` and `"512 KB"`, checked against `Content-Length` before the body and enforced while streaming — see [fetch settings](#fetch-settings)                                                                  |
| `fetch.cache`                                                | `{ enabled?, ttl?, maxEntries?, maxSize? }`              | disabled; TTL `60m`, `128` entries, `128 MiB`              | Opt-in persistent content cache and the `web_cached_content` tool — see [content cache](#content-cache)                                                                                                                                                                                                              |

Every key is optional, and unknown keys round-trip untouched: the file is never rewritten to drop fields it does not recognize.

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

- `api` — sent with that provider's own API requests: a built-in adapter's endpoint, or a user module's own calls, which receive them as `creds.headers.api`.
- `target` — sent when the _page_ is fetched, by the built-in `http` provider or by a user module's `fetchPage()`. Keyed by origin (`scheme://host[:port]`, no path) or by `"*"`. The wildcard applies to every origin, and a matching origin entry overrides it per header. Either spelling of one origin — a trailing slash, an explicit `:443`, or uppercase letters — reaches the same entry.

The provider named for `target` is the one that fetches the page, which is not always the provider that searches: a shared `provider: "brave"` cannot fetch, so the fetch slot falls back to `http` and reads `headers.http.target` — `headers.brave.target` is accepted and reported, but never sent. A page answered by an interceptor (a GitHub URL) never enters the HTTP pipeline, so no `target` header is sent either.

A provider that never fetches a page has no use for a `target` map, and a provider with no endpoint of its own has no use for an `api` map: `http` has no API endpoint, so `headers.http.api` is read and validated but unused, while a provider that never delegates has no use for `target`. Either map is accepted rather than refused because a user module reads the same provider entry. `/webbox status` marks a half that a built-in provider's requests cannot carry with `(not used by this provider)`.

The split keeps a credential where it belongs: an `api` header never reaches a page, and a `target` header never reaches a vendor API. `"*"` is an explicit opt-in to send those headers to any URL the model asks for.

Headers are merged over what the client builds for itself, matching names case-insensitively — a configured `authorization` replaces the adapter's `Authorization` rather than adding a second value. A configured header that replaces an authentication header does **not** satisfy a declared `connection.apiKey`: the provider still reports the key as missing until it is set.

An entry that cannot be sent is dropped when it is read, and the rest still apply: the name must be an RFC 9110 field name and not one the transport owns (`host`, `content-length`, `connection`, `transfer-encoding`); the value may not contain CR or LF; each must be Latin-1; and one name may not appear twice in different case. `/webbox status` reports how many entries are in effect and how many were dropped — counts, never a name or a value.

Headers stop at an origin boundary: an `api` set stops applying at the first redirect hop that leaves the endpoint's origin, and a `target` set is re-resolved per hop, so a redirect only receives what is configured for the origin it lands on.

## Provider options

Providers can declare named string options, each with optional environment variables and a default. Configure an option under `options.<provider>.<option>`:

```json
{
  "options": {
    "grok": { "model": "grok-4.7" },
    "gemini": { "model": "gemini-4-hydrogen" }
  }
}
```

Resolution checks the declared environment variables first, then `options.<provider>.<option>`, then the declared default. Values are trimmed; an empty or whitespace-only value falls through to the next tier. Only options a provider declares are resolved and passed to it; other keys round-trip in the file but are not injected. `/webbox config` does not prompt for provider options — edit `config.json` or set the environment variable. `/webbox status` prints each declared option with its value and source (`env`, `config`, `default` or `unset`).

## Network and proxies

`proxy` decides where each path's requests go. `api` and `fetch` are configured separately:

- `api` — a provider's own endpoint: the request that searches or scrapes.
- `fetch` — the built-in page pipeline: `web_fetch` through the `http` provider, and whatever `fetchPage()` a provider module calls.

Allowed values:

| Value                 | Meaning                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"direct"` (default)  | No proxy.                                                                                                                                                                    |
| `"env"`               | The standard variables: `HTTPS_PROXY`/`https_proxy`, `HTTP_PROXY`/`http_proxy` and `NO_PROXY`/`no_proxy`. An HTTPS request uses `HTTPS_PROXY`, falling back to `HTTP_PROXY`. |
| `"http://proxy:8080"` | That proxy, with credentials in the URL's userinfo. `https://` is accepted too.                                                                                              |

A string applies to every path:

```json
{ "proxy": "env" }
```

An object decides them separately, where an omitted field is `direct` and never the other path's choice:

```json
{ "proxy": { "api": "direct", "fetch": "http://proxy.corp:8080" } }
```

`NO_PROXY` applies whether the proxy comes from the environment or from config: an entry (`*`, a host, a `.suffix` or `*.suffix`, each optionally with a port) sends that request direct. A trailing dot names the same host, and an IPv6 literal goes in brackets (`[::1]`, `[::1]:8080`). CIDR entries and entries carrying a scheme (`http://example.com`) are not supported. Routing is decided per request and per redirect hop, so a redirect to an exempted host is fetched directly.

**What a proxied fetch gives up.** The page pipeline resolves a URL's addresses and pins the socket to the ones it validated. Through a proxy the proxy resolves the name, so that check would describe a request nobody makes: a proxied hop is still checked for protocol, credentials and private _literals_, but a name that resolves to a private address reaches whatever the proxy can reach. `/webbox status` reports this, and `fetch` stays `direct` unless you configure otherwise.

**Misconfiguration fails closed.** A value that is not `direct`, `env` or an http(s) URL makes that path's requests fail with `Proxy is misconfigured: …` — it is never quietly treated as `direct`. That includes a value of the wrong type and an object with a key other than `api` or `fetch`: the loader's config schema deliberately leaves `proxy` untyped so a typo reaches the resolver and fails instead of being dropped as a schema violation would be. The published JSON Schema for editors still describes valid proxy shapes and rejects obviously malformed values there; that pattern is an approximation, while the loader's URL parser remains authoritative and keeps the fail-closed path. A proxy URL is never part of the message, since it can carry credentials. A proxy that cannot be reached fails the request rather than falling back to a direct connection.

**Not supported**: operating-system proxy settings (Windows registry, macOS network settings, GNOME), PAC files, `ALL_PROXY`, and SOCKS proxies.

**Not routed here**: the extension installs no global `fetch` dispatcher, so `git` and `gh` keep their own proxy configuration, and a provider module's own requests are its own. A `direct` api path runs on the host's `fetch` and therefore inherits a proxy the host process enabled for it (Node started with `NODE_USE_ENV_PROXY=1`, for instance); with `api: "env"` the extension decides instead.

## Provider chains

`provider.search` and `provider.fetch` accept a single provider name or an ordered list. The first entry is the primary provider; the rest are fallbacks tried in order when the primary fails with an eligible error.

```json
{
  "provider": {
    "search": ["brave", "exa"],
    "fetch": ["http", "jina", "tavily"]
  }
}
```

A string is a one-provider chain; nothing is retried. An explicit per-call `provider` bypasses the whole chain. Retryable network/HTTP failures, provider errors, and short HTML extracted by the local `http` provider (under 200 characters) may fall back. Configuration errors (including a missing key on a fallback provider), invalid requests, guard refusals, unsupported content and cancellation are never swallowed by fallback. Every entry must serve that slot's capability and appear only once; an empty, duplicate or incompatible list is reported by `/webbox status` and refused before a call starts. Fallback is reported in `details.fallbackUsed`, `details.attempts` and a note in the tool text; see [ADR 0007](adr/0007-provider-chains.md).

## Fetch settings

`fetch` groups settings for the local page pipeline:

- `fetch.maxDownloadSize` — maximum size one local download may read, default `20971520` bytes (20 MiB). Accepts a number of bytes or a human-readable string such as `"10MB"`, `"1.5 MiB"` or `"512 KB"`; `KB`/`MB`/`GB` use 1024-based multiples, like `KiB`/`MiB`/`GiB`, and matching is case-insensitive. The local `http` provider checks `Content-Length` before reading any body and also enforces the limit while streaming, for text, PDF and binary responses. A response over the limit fails with `<subject> exceeds the <limit> size limit`; text pages keep their 4 MB truncation cap unless this limit is lower, in which case the lower limit is a hard cap. It applies to `web_fetch` through the built-in `http` provider and to module `fetchPage()` calls; vendor providers fetch pages on their own and are not covered.
- `fetch.cache` — the optional persistent content cache described below.

## Content cache

The persistent content cache is off by default. Setting `fetch.cache.enabled: true` stores successful `web_fetch` bodies under `<agent-dir>/webbox/cache/content/` (directory `0700`, files `0600`) and registers `web_cached_content` on the next load.

```json
{
  "fetch": {
    "cache": {
      "enabled": true,
      "ttl": "60m",
      "maxEntries": 128,
      "maxSize": "128 MiB"
    }
  }
}
```

Cache ids are opaque random ids, not URL hashes. `ttl` accepts a number of minutes or a human-readable duration such as `"30m"`, `"1h"` or `"1.5h"` (units `ms`, `s`, `m`, `h` and `d`, case-insensitive). `maxSize` accepts a number of bytes or a human-readable size such as `"128 MiB"`; it caps the total cached size and also prevents a single larger entry from being cached. Entries are written atomically and removed when expired, corrupt or over the entry/byte limits. Credentials, cookies, original headers, failures, binary responses, and guard-refused requests are never stored; requests using configured provider `target` headers are skipped. `web_fetch` accepts `fresh: true` to bypass a cached hit and store a new result. `details.fullOutputPath` remains the per-call truncation spill file, not a cache path. See [tools.md](tools.md#web_cached_content).

## Failure behavior

When the file is missing, is not valid JSON, or is a directory, the whole file degrades to an empty config rather than crashing the session. A schema violation degrades per field: only the offending paths are dropped for the session (an empty config remains the floor when nothing salvageable is left).

Guidance validation is independently fail-soft: an empty string, a wrong type, or an empty array in any `promptSnippet` / `promptGuidelines` / `description` field silently falls back to the built-in default for that field alone. The other fields are unaffected.

## When a change lands

| You changed                                                                       | Takes effect                  |
| --------------------------------------------------------------------------------- | ----------------------------- |
| `provider` saved through `/webbox` without changing the tool set                  | immediately for the next call |
| `provider` edited outside `/webbox`, or a save that changes which tools exist     | the next Pi session start     |
| `apiKeys`, `baseUrls`, `options`, `headers`, `proxy.api`                          | the next tool call            |
| `proxy.fetch`, `fetch.maxDownloadSize`, `fetch.cache`, `guidance`, `interceptors` | the next Pi session start     |

`/webbox status` prints `in effect now:` and `on next load:` when the file and the running session resolve different provider bindings. A save that changes the tool set only lands on the next load; edits made outside `/webbox` to slot `provider` values also wait for the next load.

## Executor guidance overrides

`promptSnippet`, `promptGuidelines` and `description` control what the model is told about `web_search` and `web_fetch`. Overrides are read from `guidance.search` and `guidance.fetch`. `web_answer` always ships its built-in snippet, guidelines and description — a `guidance.answer` key is not read.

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

| Command             | What it does                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `/webbox`           | Each tool's provider, the config path, and the command list. Read-only                      |
| `/webbox status`    | The full report: slots, providers, cache, network, interceptors, and any module diagnostics |
| `/webbox config`    | Pick a provider per tool and enter its fields                                               |
| `/webbox providers` | Every provider this load can offer: its capabilities, and what its connection still needs   |
| `/webbox help`      | The command list and when a save takes effect                                               |

Only `config` ever changes anything; the other subcommands read and report. `config` is also the only one that needs a dialog, so without one it says so. Their output travels through the command notification channel, which non-interactive sessions have nowhere to show. An unknown subcommand, or an argument a subcommand does not take, prints the usage line and stops there — a typo never starts a configuration flow.

### `/webbox config`

Asks for a provider per tool — search, then fetch, then answer. Each prompt lists the slot's current provider first, then the row that turns it off (`None (disables web_search)`, `None (disables web_fetch)` or `None (disables web_answer)`), then the rest, and lists only providers that can serve that slot (so the built-in `http` provider is what "fetch" offers for direct page fetches). A provider is marked `(configured)` when its declaration is satisfied, or with what it still needs (`(no API key)`, `(no base URL)`, `(no valid base URL)`) otherwise; a configured chain also shows its providers in order. Pressing Enter keeps the current value, and re-selecting the current primary keeps the configured fallback tail; edit `config.json` to reorder or change the chain. Picking the same provider for several slots asks for its fields once.

What it then asks for comes from the provider's declaration, in this order: base URL, then API key. The possible answers are distinct — **empty** keeps the stored value, **a single `-`** clears it, and **cancelling** (Esc) abandons the save; each prompt's title states what leaving it empty does. A field whose value comes from an environment variable is reported instead of asked for, because a value typed here would be shadowed by that variable. A provider whose required field is still missing is saved anyway with an error line naming it; the tool reports the same gap before it calls the provider.

Disabling every slot is allowed: the save writes `{"search": null, "fetch": null, "answer": null}`, no tool is registered on the next load, and `/webbox config` is the only way back. Only an explicit `null` disables a slot; an omitted field means "default" (and the answer slot's default is off), which is why `/webbox config` always writes every slot.

A save that would change the registered tool set cannot unregister anything, so `/webbox` says so instead of pretending:

```
Saved: search = Tavily, fetch = disabled, answer = disabled to ~/.pi/agent/webbox/config.json. Restart Pi for the tool set to change
```

Without an interactive session it reports that it needs one, and points at `/webbox status`.

### `/webbox status`

Prints the resolved configuration without changing anything:

- the config file path in use
- one line per tool: its provider chain and the tier that decided it — `config`, `default`, or `fallback` with the name it fell back from — or `disabled (set to null)` / `disabled (no default)` / `invalid (<reason>)` when no provider serves it. `set to null` is a `null` in the file; `no default` is a slot nothing named and no default fills, which is only the answer slot. Each configured fallback gets a line showing whether it is `ready` or what it is missing
- `in effect now:` and `on next load:` lines when the file and this session resolve different tool bindings — a save that changes which tools exist, or an edit made outside `/webbox` to provider slots, only lands on the next load. Credential, base URL, option, header and `api`-proxy edits are read on the next tool call; `fetch` proxy, download size, cache, guidance and interceptors wait for the next load. Each line reads `search = <provider>, fetch = <provider>, answer = <provider>`, with `(not registered)` for a tool this session does not have
- which provider modules were skipped, and why
- one line per provider that declares a connection or options: its API key and base URL as resolved, plus each declared option's value and source (`env`, `config`, `default` or `unset`), with the tier that supplied each connection value and the fields it is still missing. A key is abbreviated to a short prefix and suffix separated by `...`; keys too short to abbreviate safely are masked whole as `***`. A base URL is reported as a state — `set`, `unset` or `invalid` — never as the value, which can carry credentials in its userinfo or query string
- for a provider with configured [custom request headers](#custom-request-headers): `headers <n> api, <n> target origin(s)`, plus `<n> dropped` for entries that failed validation — counts only, never a name or a value. A provider that declares no connection still gets this line when it has headers, so `headers.http.target` is visible
- a `URL interceptors:` block reporting the GitHub interceptor's state
- a `content cache:` block showing whether the cache is enabled and, when enabled, its limits and directory path
- a `network:` block giving each path's proxy setting: the source it came from (`direct`, the environment variable names, or `config`) and, on the `fetch` path, that proxied hops skip the address checks. A proxy URL is never printed because it can carry credentials

## Environment variables

All values are trimmed, so an empty or whitespace-only variable counts as unset. A provider's environment variable wins over its config-file entry. The `Default` column applies when neither the variable nor the config file supplies a value; the tier order and what an unusable value does are in [provider resolution](dev/provider-resolution.md).

### Provider API keys

These variables win over `apiKeys.<provider>`. DuckDuckGo, Mwmbl, SearXNG and the built-in `http` provider require no API key.

| Provider        | Key variable(s)                                |
| --------------- | ---------------------------------------------- |
| Brave           | `BRAVE_SEARCH_API_KEY`                         |
| Mwmbl           | `MWMBL_API_KEY` (optional)                     |
| Tavily          | `TAVILY_API_KEY`                               |
| Serper          | `SERPER_API_KEY`                               |
| Exa             | `EXA_API_KEY`                                  |
| You.com         | `YOUCOM_API_KEY` (or `YDC_API_KEY`)            |
| Jina            | `JINA_API_KEY`                                 |
| Firecrawl       | `FIRECRAWL_API_KEY`                            |
| FastCRW         | `FASTCRW_API_KEY` (or `CRW_API_KEY`)           |
| Perplexity      | `PERPLEXITY_API_KEY`                           |
| Kagi            | `KAGI_API_KEY`                                 |
| Parallel        | `PARALLEL_API_KEY`                             |
| Linkup          | `LINKUP_API_KEY`                               |
| Ollama          | `OLLAMA_API_KEY`                               |
| DeepSeek        | `DEEPSEEK_API_KEY`                             |
| Kimi            | `MOONSHOT_API_KEY`                             |
| Z.AI            | `ZAI_API_KEY`                                  |
| Baidu (Qianfan) | `QIANFAN_API_KEY`                              |
| Doubao          | `DOUBAO_API_KEY`                               |
| MiniMax         | `MINIMAX_CODE_PLAN_KEY` (or `MINIMAX_API_KEY`) |
| Grok            | `XAI_API_KEY`                                  |
| Gemini          | `GEMINI_API_KEY`                               |

### Provider base URLs

These variables win over `baseUrls.<provider>`, or over the matching capability entry for Jina.

| Provider      | Variable            | Default                     | Notes                                            |
| ------------- | ------------------- | --------------------------- | ------------------------------------------------ |
| Mwmbl         | `MWMBL_URL`         | `https://api.mwmbl.org`     |                                                  |
| SearXNG       | `SEARXNG_URL`       | `http://localhost:8080`     |                                                  |
| Ollama        | `OLLAMA_HOST`       | `http://localhost:11434`    |                                                  |
| Jina (search) | `JINA_SEARCH_URL`   | `https://s.jina.ai`         | Wins over `baseUrls.jina.search`                 |
| Jina (fetch)  | `JINA_READER_URL`   | `https://r.jina.ai`         | Wins over `baseUrls.jina.fetch`                  |
| FastCRW       | `FASTCRW_URL`       | `https://api.fastcrw.com`   |                                                  |
| Firecrawl     | `FIRECRAWL_API_URL` | `https://api.firecrawl.dev` |                                                  |
| Kimi          | `KIMI_BASE_URL`     | `https://api.moonshot.ai`   | Regional host (`.ai` or `.cn`)                   |
| Z.AI          | `ZAI_BASE_URL`      | `https://api.z.ai`          | Regional host (`api.z.ai` or `open.bigmodel.cn`) |
| MiniMax       | `MINIMAX_BASE_URL`  | `https://api.minimax.io`    | Regional host (`.io` or `.com`)                  |

### Provider option variables

These variables win over `options.<provider>.<option>`.

| Provider | Variable              | Option  | Default             |
| -------- | --------------------- | ------- | ------------------- |
| Grok     | `XAI_ANSWER_MODEL`    | `model` | `grok-4.7`          |
| Gemini   | `GEMINI_ANSWER_MODEL` | `model` | `gemini-4-hydrogen` |

### Other variables

| Variable       | Effect                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------ |
| `GITHUB_TOKEN` | Read only to display it masked in `/webbox status`; GitHub auth itself flows through `gh`. |
