# Self-hosted providers

These built-in providers can target a self-hosted instance: **Mwmbl**, **Firecrawl**, **Jina** (its search and reader endpoints), **SearXNG**, **Ollama** and **FastCRW**. Each declares a base URL, and `/webbox config` asks only for the fields the declaration names — URL first, then key.

## SearXNG

[SearXNG](https://docs.searxng.org/) is a self-hosted metasearch engine. It needs a base URL and nothing else: SearXNG has no authentication of its own, so the provider declares no key.

```sh
export SEARXNG_URL=http://localhost:8080
```

If your instance sits behind a reverse proxy or gateway that demands a credential, configure it as a request header instead of a key — it travels with the provider's own API calls:

```json
{ "headers": { "searxng": { "api": { "Authorization": "Bearer …" } } } }
```

Basic auth works the same way, with `Basic <base64 of user:password>`. See [configuration.md](configuration.md#custom-request-headers).

Base-URL resolution: `SEARXNG_URL` → `baseUrls.searxng` in the config file → the declared default in [configuration.md](configuration.md#environment-variables). That default counts, so SearXNG works without any setup. A value that is not an http(s) URL is refused rather than replaced: the call fails with `Provider "searxng" needs a valid http(s) base URL. Run /webbox config to configure it.`

### JSON output must be enabled

Your instance must have `json` listed under `search.formats` in `settings.yml`. Default SearXNG installs ship with JSON disabled and return `403 Forbidden` otherwise (see the [SearXNG search API docs](https://docs.searxng.org/dev/search_api.html)). The provider surfaces that case with an actionable hint appended to the error:

- `403` → _JSON output disabled; enable 'json' under 'search.formats' in its settings.yml_
- `401` → _rejected by a reverse proxy; set its credential under `headers.searxng.api`_

### Running SearXNG locally with Docker

The `searxng/searxng` entrypoint **overwrites** `/etc/searxng/settings.yml` on first start with the bundled default (which ships `formats: [html]` only). Pre-populating the mounted file does not stick — wait for the entrypoint, then patch:

```sh
mkdir -p ~/.searxng
docker run -d --name searxng --restart unless-stopped \
  -p 8080:8080 -v "$HOME/.searxng":/etc/searxng \
  -e BASE_URL=http://localhost:8080/ searxng/searxng:latest
sleep 5  # wait for entrypoint to write settings.yml
sed -i.bak '/^  formats:$/,/^[^ ]/ { /- html/a\
    - json
}' ~/.searxng/settings.yml
docker restart searxng

# Sanity check — a number > 0 means it's wired correctly
curl -sf 'http://localhost:8080/search?q=hello&format=json' | jq '.results | length'
```

A `403` here means JSON is still disabled — re-check `~/.searxng/settings.yml`. Works identically on Docker Desktop and OrbStack. For a throwaway test instance, swap `~/.searxng` for `/tmp/searxng` and drop `--restart unless-stopped`.

### Fetching

SearXNG can only search, so it cannot fill the fetch slot (`/webbox config` does not offer it there). With a shared string (`"provider": "searxng"`), the fetch slot resolves to the built-in `http` provider, which is the HTTP pipeline plus text/Markdown conversion: URLs returned by `web_search` are readable with no extra setup, and every `format` is honored. In the object form, write `"fetch": "http"` to say the same thing explicitly.

## Mwmbl

[Mwmbl](https://github.com/mwmbl/mwmbl) is an open-source search engine that can be run yourself (Python, PostgreSQL and Redis). Upstream notes that a self-hosted instance only searches data you crawl and store yourself, with its own S3-compatible storage and crawler setup; see the [developer guide](https://book.mwmbl.org/page/developers/) and [deployment notes](https://github.com/mwmbl/mwmbl/wiki/Deployment).

```sh
export MWMBL_URL=http://localhost:8000
```

Base-URL resolution: `MWMBL_URL` → `baseUrls.mwmbl` in the config file → the declared default `https://api.mwmbl.org` in [configuration.md](configuration.md#environment-variables). A value that is not an http(s) URL is refused rather than replaced: the call fails with `Provider "mwmbl" needs a valid http(s) base URL. Run /webbox config to configure it.` The provider appends `/api/v2/search/` to the resolved base URL, so point it at the instance root or mounted prefix. The API key remains optional and is sent as `X-API-Key` when set.

## Ollama

[Ollama](https://ollama.com) exposes web search and web fetch as built-in capabilities. Local use needs no third-party key; cloud use requires one.

### Local

```sh
ollama serve
```

That is all — the provider uses its declared localhost default and no API key is needed. If the instance is not running, the error is `Could not connect to Ollama at <host>. Make sure Ollama is running (ollama serve).`

### Cloud

```sh
export OLLAMA_HOST=https://ollama.com
export OLLAMA_API_KEY=your_api_key   # generate at https://ollama.com/settings/keys
```

Or run `/webbox config`, select **Ollama**, and enter the URL and key interactively.

### Resolution

- **Base URL**: `OLLAMA_HOST` → `baseUrls.ollama` in the config file → the declared default in [configuration.md](configuration.md#environment-variables). A value that is not an http(s) URL is refused rather than replaced: the call fails with `Provider "ollama" needs a valid http(s) base URL. Run /webbox config to configure it.`
- **API key**: `OLLAMA_API_KEY` → `apiKeys.ollama` in the config file. Optional for local, required for cloud.

### API paths

The provider picks the endpoint pair from the resolved host, so you never set it by hand:

| Host                                         | Search path                    | Fetch path                    |
| -------------------------------------------- | ------------------------------ | ----------------------------- |
| `localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]` | `/api/experimental/web_search` | `/api/experimental/web_fetch` |
| anything else (cloud)                        | `/api/web_search`              | `/api/web_fetch`              |

Ollama is a full provider: `web_fetch` uses its native extraction endpoint rather than the built-in HTML pipeline.

## Firecrawl

Firecrawl publishes an open-source server, and its managed API is the same server with a key in front. The Docker quickstart brings it up on port 3002 with authentication disabled:

```sh
export FIRECRAWL_API_URL=http://localhost:3002
```

Base-URL resolution: `FIRECRAWL_API_URL` → `baseUrls.firecrawl` in the config file → the declared default in [configuration.md](configuration.md#environment-variables). The same variable name is what Firecrawl's own SDK and MCP server read, so one export serves every client. A self-hosted instance ignores the Bearer token it receives, so the key field still needs a value; the adapter speaks the v2 API, which is what current releases serve.

## FastCRW

[CRW](https://docs.fastcrw.com/) is a Rust scraping and search API — the open-source engine behind fastCRW Cloud. It serves the same `/v1/search` and `/v1/scrape` routes whether it runs on `api.fastcrw.com` or on your own machine, so only the base URL changes.

```sh
export FASTCRW_URL=http://localhost:3000
```

Base-URL resolution: `FASTCRW_URL` → `baseUrls.fastcrw` in the config file → the declared default in [configuration.md](configuration.md#environment-variables). Unlike SearXNG and Ollama, FastCRW's default is the hosted API, which needs a key for every call, so the declaration requires one; as with Firecrawl, a self-hosted instance ignores the token it receives but still needs a non-empty key field. The key is read from `FASTCRW_API_KEY`, then from CRW's own `CRW_API_KEY`. Setting either by hand is optional: `/webbox config` asks for the URL and the key.

## Jina

`web_search` and `web_fetch` take their own URL, since searching and reading are separate services.

The reader has an open-source server ([`ghcr.io/jina-ai/reader:oss`](https://github.com/jina-ai/reader)), which takes the target URL as its path — the same shape as `r.jina.ai`:

```sh
docker run --rm -p 3000:8081 ghcr.io/jina-ai/reader:oss
export JINA_READER_URL=http://localhost:3000
# Optional, for a search endpoint of your own
export JINA_SEARCH_URL=https://search.example.com
```

The image listens on `8080` (h2c, what Cloud Run talks to) and `8081` (HTTP/1.1, for anything that does not speak h2c); mapping `8081` is the documented quick-try path. Upstream documents the read route this way; it documents no local search route, so `JINA_SEARCH_URL` only helps when you have a search endpoint of your own that answers `GET /<query>` the way `s.jina.ai` does.

Base-URL resolution: `JINA_SEARCH_URL` → `baseUrls.jina.search` → the declared search default for `web_search`, and `JINA_READER_URL` → `baseUrls.jina.fetch` → the declared reader default for `web_fetch`, each listed in [configuration.md](configuration.md#environment-variables). A string at `baseUrls.jina` answers every capability. The key is still required either way, and `/webbox config` asks for the URL before the key, only for the capabilities the chosen slots use.

## Note on the host guard

A provider URL pointing at `http://localhost` is intentionally reachable: `FIRECRAWL_API_URL`, `FASTCRW_URL`, `JINA_SEARCH_URL`, `JINA_READER_URL`, `MWMBL_URL`, `SEARXNG_URL` and `OLLAMA_HOST` are provider endpoints, not pages fetched on the model's behalf, so `web_fetch`'s host guard does not apply to them. See [tool internals](dev/tool-internals.md#host-guard).
