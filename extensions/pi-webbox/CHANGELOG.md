# pi-webbox

## 0.2.0

### Minor Changes

- ec1b220: - `web_search` now works without an API key using DuckDuckGo by default; add filters (recency, domains, language, and region), batch queries, and provider fallback.
  - `web_fetch` now supports fetching multiple URLs, extracting text from PDFs locally (including CJK documents), saving recognized binary responses with a configurable download limit, and decoding all HTML character entities.
  - Add an optional persistent content cache (`fetch.cache`) and the `web_cached_content` tool for paging through or searching cached content.
  - Read GitHub issues and pull requests when the GitHub interceptor is enabled.
  - Configure the Grok or Gemini `web_answer` model through provider options (`options.<provider>.model`) or its environment variable (`XAI_ANSWER_MODEL`, `GEMINI_ANSWER_MODEL`); the default model stays pinned.

  Existing built-in providers keep working, and the new features are opt-in except the new default search provider. This release also includes breaking provider API cleanup: provider modules must update to the new provider API, and the package root no longer exports the embedder registration surface (`registerWebTools`, `RegisterOptions`, `createInterceptorChain`, `InterceptorChain`, `GitHubInterceptor`, `UrlInterceptor`); `PageFetcher` and `PageRequestOptions` remain exported for provider runtime types. See `docs/dev/custom-providers.md` and the developer docs. The GitHub interceptor's config keys changed from `maxRepoSizeMB` and `cloneTimeoutSeconds` to `maxRepoSize` (for example `"350MB"`) and `cloneTimeout` (for example `"30s"`); the old keys are ignored and fall back to defaults.

## 0.1.0

First release: web search, page fetching and grounded answers for Pi, across 23 built-in providers.

- **Three tools.** `web_search` returns titled results with URLs and snippets; `web_fetch` returns one page as text, Markdown or the raw body; `web_answer` returns a vendor-synthesized answer with the sources it cites, and costs one model call at the vendor.
- **23 built-in providers**, each on its own API — search services, vendor retrieval endpoints, Grok and Gemini for answers, and a keyless `http` fetcher for the page pipeline. Each provider takes its own key and base URL, and the docs list what serves which tool.
- **Chosen per slot or per call.** `provider` in `~/.pi/agent/webbox/config.json` binds a provider per tool; a `provider` argument on any call uses another one for that call alone, without touching the saved choice.
- **Self-hosted endpoints, request headers and proxies.** A base URL comes from the provider's environment variable, then the config, then its declared default; extra headers can be configured per provider and per origin; proxying is configured separately for a provider's own requests and for page fetching.
- **Your own provider modules.** A module in `~/.pi/agent/webbox/providers/` can add a provider, or take on search, fetch and answer itself — same keys, base URLs and slots as the built-ins.

Requires Node 22 or newer. Run `/webbox config` to pick providers and enter what they need; `web_answer` stays off until you choose a provider for it.
