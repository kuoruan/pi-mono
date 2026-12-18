---
"pi-webbox": minor
---

- `web_search` now works without an API key using DuckDuckGo by default; add filters (recency, domains, language, and region), batch queries, and provider fallback.
- `web_fetch` now supports fetching multiple URLs, extracting text from PDFs locally (including CJK documents), saving recognized binary responses with a configurable download limit, and decoding all HTML character entities.
- Add an optional persistent content cache (`fetch.cache`) and the `web_cached_content` tool for paging through or searching cached content.
- Read GitHub issues and pull requests when the GitHub interceptor is enabled.
- Configure the Grok or Gemini `web_answer` model through provider options (`options.<provider>.model`) or its environment variable (`XAI_ANSWER_MODEL`, `GEMINI_ANSWER_MODEL`); the default model stays pinned.

Existing built-in providers keep working, and the new features are opt-in except the new default search provider. This release also includes breaking provider API cleanup: provider modules must update to the new provider API, and the package root no longer exports the embedder registration surface (`registerWebTools`, `RegisterOptions`, `createInterceptorChain`, `InterceptorChain`, `GitHubInterceptor`, `UrlInterceptor`); `PageFetcher` and `PageRequestOptions` remain exported for provider runtime types. See `docs/dev/custom-providers.md` and the developer docs. The GitHub interceptor's config keys changed from `maxRepoSizeMB` and `cloneTimeoutSeconds` to `maxRepoSize` (for example `"350MB"`) and `cloneTimeout` (for example `"30s"`); the old keys are ignored and fall back to defaults.
