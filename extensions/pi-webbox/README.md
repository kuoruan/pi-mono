# pi-webbox

Web tools for [Pi Agent](https://github.com/earendil-works/pi):

- **`web_search`** — search results with titles, URLs, and snippets, with optional filters and batch queries.
- **`web_fetch`** — one http/https page or a batch of pages as text, Markdown, raw body, locally extracted PDF text or a saved binary file.
- **`web_cached_content`** — cached page content from `web_fetch`, with paging and `findText` lookup.
- **`web_answer`** — a synthesized answer with its cited sources, from an answer provider such as Grok or Gemini.

Fork of [`@juicesharp/rpiv-web-tools`](https://www.npmjs.com/package/@juicesharp/rpiv-web-tools) (MIT).

## Install

```sh
pi install npm:pi-webbox                # once published
pi install ./extensions/pi-webbox       # or from a checkout
```

Restart the Pi session, then run `/webbox config` to pick a provider and enter its key; `/webbox` on its own shows what is bound now. Setting the provider's key environment variable skips the command entirely.

`web_search` defaults to DuckDuckGo's keyless HTML endpoint; most other search providers need credentials, while Mwmbl, SearXNG and a local Ollama can run without a key. `web_fetch` retrieves the page locally through the built-in `http` provider (no API key; fetches directly over HTTP/HTTPS) unless you name a remote provider that fetches pages for you; that provider may bill the call. `web_answer` is off by default and registered only when `provider.answer` names an answer-capable provider, because each answer spends a model call at the vendor.

## Configure

The command is `/webbox` and the config file is `~/.pi/agent/webbox/config.json`. Provider selection is persisted there: `provider` picks one provider for both search and fetch, a separate provider per slot, or an ordered fallback list for search and fetch. Provider modules under `~/.pi/agent/webbox/providers/` add more providers. Optional `fetch` settings are explicit opt-ins: `fetch.cache` enables the content cache, and `fetch.maxDownloadSize` sets the local download limit in bytes or a human-readable size such as `"10MB"`. Without these settings, each slot uses one provider and the content cache stays off. A call to `web_search`, `web_fetch` or `web_answer` can name another usable provider with its own `provider` parameter; this bypasses the chain and changes nothing on disk. Provider keys come from the provider's environment variable or from `/webbox config`. Provider-specific string options, such as the Grok or Gemini `web_answer` model, live under `options.<provider>.<option>`; the provider's declared environment variable wins over the config value.

GitHub issues and pull requests are read through the opt-in GitHub interceptor, which uses `gh` or `git`. When the interceptor is off, such URLs are fetched through the ordinary configured fetch provider.

## Using it

- [Tool reference](docs/tools.md) — what each tool returns, its parameters, cost and failure modes.
- [Providers](docs/providers.md) — the built-in providers, how to choose one, key and base-URL variables.
- [Configuration](docs/configuration.md) — every config key, custom request headers, proxies, `/webbox status`.
- [GitHub URL interceptor](docs/github-interceptor.md) — opt-in: a `github.com` URL returns repository content instead of the rendered page.

## Self-hosting

- [Self-hosted providers](docs/self-hosted.md) — Mwmbl, SearXNG, Ollama, Firecrawl, FastCRW and Jina, including a Docker recipe.

## Developing

- [Provider modules](docs/dev/custom-providers.md) — a module in `~/.pi/agent/webbox/providers/`: the contract and its connection declaration.
- [Developer docs](docs/dev/) — internals, the resolution rules behind the config, and the ADRs.

## Requirements

- Node.js ≥ 22 and a running Pi Agent host.
- No credentials are needed for the default DuckDuckGo search, Mwmbl, SearXNG, or a local Ollama. A keyed provider with no key throws `Provider "…" needs an API key` rather than silently falling back.
- `gh` or `git` only for the opt-in GitHub interceptor. Nothing else in the package shells out.

## Development

```sh
pnpm install
pnpm --filter pi-webbox test    # vitest
pnpm --filter pi-webbox check   # tsc --noEmit
```

Tests redirect `HOME` to a temp directory (`tests/setup.ts`) and stub `fetch`, so they touch neither the network nor your real config.

## License

MIT — see [LICENSE](LICENSE).
