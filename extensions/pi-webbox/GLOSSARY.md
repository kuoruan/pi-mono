# pi-webbox

Web search and fetch for Pi: two tools (`web_search`, `web_fetch`), one `/webbox` command, and a set of providers.

## Language

### Providers

**Provider**: Something that runs a search or a fetch request for one backend — a built-in adapter or a user-authored module. _Avoid_: backend, vendor, engine

**Built-in provider**: One of the fifteen adapters shipped in `src/providers/`, declared in the catalog by its metadata, its `capabilities` and its `create`. Fourteen are search backends; `http` is the plain-HTTP fetch provider. _Avoid_: bundled provider, internal provider

**Provider module**: A user-authored TypeScript or JavaScript file in `<agent-dir>/webbox/providers/`, default-exporting a provider. _Avoid_: custom provider (Pi uses that for model providers), plugin, loader file

**Capability**: Which of the two requests a provider can run — `search`, `fetch`, or both. Declared as `capabilities` next to the adapter, because choosing a provider must not depend on credentials resolving; tests pin the declaration to what the adapter implements. _Avoid_: role, type, kind

**Connection declaration**: A provider's `connection` field: which of `apiKey` / `baseUrl` it uses, whether each is required, the environment variables that may supply it, and a default. `baseUrl` is one declaration for both tools, or one per capability when the endpoints are separate services. Absent means unsupported. _Avoid_: credential metadata, env-var fields

**Readiness**: Whether every field a provider's connection declares as required currently resolves — including a declared default. Drives `(configured)` / `(no API key)` / `(no base URL)`. _Avoid_: configured flag, setup state

**Reserved name**: A provider name that is already registered — a built-in, or a module that loaded earlier. A later module using it is skipped with a diagnostic. _Avoid_: replacement, override (reserved for the per-call parameter), shadow

**Default fetch provider**: The built-in `http` provider, which serves the `fetch` slot when nothing else does — the fetch slot's default, a shared string's fallback when the shared provider cannot fetch, and what a module reaches through `CustomFetchContext.fetchPage()`.

**Page fetcher**: The guarded HTTP → text/Markdown pipeline (`fetch/page.ts`), created over two injected network ports — the transport and the resolver. The `http` provider and `CustomFetchContext.fetchPage()` both call the same one; vendor adapters and module own-API calls use `globalThis.fetch` instead. _Avoid_: HTTP client, fetcher (unqualified)

**Interceptor chain**: The URL specialists one load built, held as a value on the session rather than in module state. `web_fetch` consults it before any provider; `/webbox status` reports it. _Avoid_: interceptor registry, global chain

**Slot resolution**: What one slot resolved to: `provider` (with `config` / `default` / `fallback` as its source), `disabled` (an explicit `null`), or `invalid` (an unknown name or one without that capability). Only `provider` registers the tool.

**Per-call provider**: The `web_search` parameter that targets a provider for one call without changing configuration. _Avoid_: override

### Selection

**Provider slot**: One of the two configured positions, `search` and `fetch`, each holding a provider name or nothing. _Avoid_: channel, lane, tool provider

**Search provider**: The provider the `search` slot resolves to. _Avoid_: active provider, default provider

**Fetch provider**: The provider the `fetch` slot resolves to. _Avoid_: extraction provider, active provider

**Custom request headers**: A user's `headers.<provider>` entry, split by the request it goes to — `api` for that provider's own endpoint, `target` for the page being fetched (by origin, or `"*"`). The split keeps an API credential off a page the model chose. _Avoid_: extra headers, default headers

**Tool registration**: Whether `web_search` and `web_fetch` exist in the session at all, decided when the extension loads from which slots are configured. A save that keeps that set moves a tool's binding immediately; a save that changes it leaves the registered tools bound as they were until the next load. _Avoid_: active tools (Pi's session-wide set, which this extension does not touch), enable/disable

### Configuration and failure

**Guidance**: Per-tool prompt text a user may override in the config file — `promptSnippet`, `promptGuidelines`, `description` — falling back to the built-in default per field. _Avoid_: prompt, instructions

**Degradation**: The failure posture: a broken config file reads as `{}`, a broken field is dropped alone, a broken provider module is skipped with a diagnostic, and none of them stops the tools. _Avoid_: fallback (that word is for the `http` provider), resilience

**Provider diagnostic**: The record of a provider module that was skipped and why, listed by `/webbox status`. A failed import or export read is reported as a fixed phrase — never another module's error text, which can carry a URL or a token — while a contract violation names the field. _Avoid_: error, warning
