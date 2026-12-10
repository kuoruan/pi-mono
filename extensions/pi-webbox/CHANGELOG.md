# pi-webbox

## 0.1.0

First release: web search, page fetching and grounded answers for Pi, across 23 built-in providers.

- **Three tools.** `web_search` returns titled results with URLs and snippets; `web_fetch` returns one page as text, Markdown or the raw body; `web_answer` returns a vendor-synthesized answer with the sources it cites, and costs one model call at the vendor.
- **23 built-in providers**, each on its own API — search services, vendor retrieval endpoints, Grok and Gemini for answers, and a keyless `http` fetcher for the page pipeline. Each provider takes its own key and base URL, and the docs list what serves which tool.
- **Chosen per slot or per call.** `provider` in `~/.pi/agent/webbox/config.json` binds a provider per tool; a `provider` argument on any call uses another one for that call alone, without touching the saved choice.
- **Self-hosted endpoints, request headers and proxies.** A base URL comes from the provider's environment variable, then the config, then its declared default; extra headers can be configured per provider and per origin; proxying is configured separately for a provider's own requests and for page fetching.
- **Your own provider modules.** A module in `~/.pi/agent/webbox/providers/` can add a provider, or take on search, fetch and answer itself — same keys, base URLs and slots as the built-ins.

Requires Node 22 or newer. Run `/webbox config` to pick providers and enter what they need; `web_answer` stays off until you choose a provider for it.
