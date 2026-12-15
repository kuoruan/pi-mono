# pi-webbox

Web tools for [Pi Agent](https://github.com/earendil-works/pi):

- **`web_search`** — a search API, returned as titled results with URLs and snippets.
- **`web_fetch`** — one http/https page as text, Markdown or the raw body.
- **`web_answer`** — a synthesized answer with its cited sources, from Grok or Gemini.

Fork of [`@juicesharp/rpiv-web-tools`](https://www.npmjs.com/package/@juicesharp/rpiv-web-tools) (MIT).

## Install

```sh
pi install npm:pi-webbox                # once published
pi install ./extensions/pi-webbox       # or from a checkout
```

Restart the Pi session, then run `/webbox config` to pick a provider and paste its key; `/webbox` on its own shows what is bound now. Exporting the provider's key skips the command entirely.

`web_search` defaults to DuckDuckGo's keyless HTML endpoint; most other search providers need credentials, while SearXNG and a local Ollama can run without a key. `web_fetch` retrieves the page locally through the built-in `http` provider (no key, plain HTTP) unless you name a vendor that fetches pages for you — that vendor then bills the call. `web_answer` is off by default and registered only when `provider.answer` names an answer-capable provider, because each answer spends a model call at the vendor.

## Configure

The command is `/webbox` and the config file is `~/.pi/agent/webbox/config.json`. Provider selection is persisted there: `provider` names one backend for search and fetch or names each slot separately, and modules under `~/.pi/agent/webbox/providers/` add providers. A call to `web_search`, `web_fetch` or `web_answer` can name a different usable provider with its own `provider` parameter, which changes nothing on disk. Provider keys come from the provider's environment variable or from `/webbox config`.

## Using it

- [Tool reference](docs/tools.md) — what each tool returns, its parameters, cost and failure modes.
- [Providers](docs/providers.md) — the built-in providers, how to choose one, key and base-URL variables.
- [Configuration](docs/configuration.md) — every config key, custom request headers, proxies, `/webbox status`.
- [GitHub URL interceptor](docs/github-interceptor.md) — opt-in: a `github.com` URL returns repository content instead of the rendered page.

## Self-hosting

- [Self-hosted backends](docs/self-hosted.md) — SearXNG, Ollama, Firecrawl, FastCRW and Jina, including a Docker recipe.

## Developing

- [Custom providers](docs/dev/custom-providers.md) — a module in `~/.pi/agent/webbox/providers/`: the contract and its connection declaration.
- [Developer docs](docs/dev/) — internals, the resolution rules behind the config, and the ADRs.

## Requirements

- Node.js ≥ 22 and a running Pi Agent host.
- No credentials are needed for the default DuckDuckGo search, SearXNG, or a local Ollama. A keyed provider with no key throws `Provider "…" needs an API key` rather than silently falling back.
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
