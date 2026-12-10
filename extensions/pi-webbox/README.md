# pi-webbox

Web search and fetch for [Pi Agent](https://github.com/badlogic/pi-mono): `web_search` queries a search API and returns titled results with URLs and snippets, `web_fetch` reads an http/https page as text, Markdown or the raw body, and — when you enable it — `web_answer` returns a vendor-synthesized answer with the sources it cites.

This is a personal fork of [`@juicesharp/rpiv-web-tools`](https://www.npmjs.com/package/@juicesharp/rpiv-web-tools) (MIT). It is not affiliated with that project, and it is not `pi-web-tools` — a separate, unrelated package by another author. Do not install more than one of them at a time: all three register the same tool names (`web_search`, `web_fetch`) and their own `/webbox` or `/web-tools` command.

**Forked from:** `@juicesharp/rpiv-web-tools@2.16.0`, commit `a410e921cdfb883cea421aad5ebc480a5a06b763`.

The command is `/webbox` and the config file is `~/.pi/agent/webbox/config.json`. Provider selection lives in that file alone: `provider` names one backend for search and fetch or names each slot separately, and modules under `~/.pi/agent/webbox/providers/` add providers. Provider keys come from the provider's environment variable or from `/webbox config`.

## Install

```sh
pi install ./extensions/pi-webbox       # local checkout
pi install npm:pi-webbox                # once published
```

Restart the Pi session afterwards, then run `/webbox config` to pick a provider and paste its key; `/webbox` on its own shows what is bound now. Exporting the provider's key instead skips the command entirely.

`web_search` needs credentials for the provider configured for its slot. `web_fetch` uses whichever provider the fetch slot names — the built-in `http` provider by default, which needs no credentials and retrieves the page over plain HTTP. A vendor provider that declares fetch (Tavily, Exa, You.com, Jina, Firecrawl, FastCRW, Kagi, Linkup, Parallel, Serper, Kimi, Z.AI) runs its own fetch and throws if it is unkeyed; Ollama runs its own fetch too, with an optional key, and — like SearXNG, Firecrawl, FastCRW and Jina — can run on your own machine. A slot set to `null` registers no tool for it; disabling every slot leaves `/webbox` as the way back. `web_answer` is different: it spends a model call at the vendor, so it is registered only when `provider.answer` names an answer-capable provider — the built-in `grok` (`XAI_API_KEY`) or `gemini` (`GEMINI_API_KEY`), or a module of your own — and a shared provider name never enables it.

## Reference

- [Tool reference](docs/tools.md) — parameter schemas, result envelopes, dispatch order, truncation, host guard.
- [Providers](docs/providers.md) — the twenty-three built-in providers, per-slot selection, key variable names, resolution order for provider / key / base URL.
- [Custom providers](docs/custom-providers.md) — provider modules in `~/.pi/agent/webbox/providers/`: the contract, its connection declaration, and diagnostics.
- [Self-hosted backends](docs/self-hosted.md) — SearXNG, Ollama, Firecrawl, FastCRW and Jina setup, including a Docker recipe.
- [Configuration](docs/configuration.md) — every config key, custom request headers, failure behavior, guidance overrides, `/webbox status`.
- [ADRs](docs/adr/) — why the provider model looks the way it does: [0001](docs/adr/0001-custom-providers-from-a-user-directory.md) custom providers, [0002](docs/adr/0002-provider-selection-and-dispatch.md) slots, selection and dispatch, [0003](docs/adr/0003-providers-declare-their-connection.md) connection declarations, [0004](docs/adr/0004-custom-request-headers.md) custom request headers, [0005](docs/adr/0005-proxy-support.md) proxies, [0006](docs/adr/0006-answers-are-a-separate-tool.md) the opt-in answer tool.
- [GitHub URL interceptor](docs/github-interceptor.md) — opt-in: a `github.com` URL returns repository content instead of the rendered page.

## Requirements

- Node.js ≥ 22 and a running Pi Agent host.
- Credentials for at least one search provider before `web_search` works; an unkeyed provider throws `Provider "…" needs an API key` rather than silently falling back.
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
