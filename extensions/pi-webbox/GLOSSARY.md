# pi-webbox

Web search, fetch, cached content and answers for Pi: the tools `web_search`, `web_fetch`, `web_cached_content` and the opt-in `web_answer`, the `/webbox` command, and a set of providers.

The terms below are the vocabulary used by code, tests and docs. Literal field names such as `details.backend` keep their spelling even where they differ from the preferred term.

## Language

### Providers

**Provider**: A built-in adapter or provider module that implements one or more operations — search, fetch or answer. _Avoid_: backend, vendor, engine

**Vendor**: The upstream API or service a provider calls. A provider may wrap a vendor API or call a self-hosted service. _Avoid_: using vendor as a synonym for provider

**Built-in provider**: A provider shipped in `src/providers/`, declared in the catalog by a `ProviderDefinition`. A provider may declare more than one operation among search, fetch and answer. _Avoid_: bundled provider, internal provider

**Provider module**: A user-authored TypeScript or JavaScript file in `<agent-dir>/webbox/providers/` that default-exports a `ProviderDefinition`. _Avoid_: custom provider (Pi uses that term for model providers), plugin, loader file

**Capability**: An operation a provider declares — `search`, `fetch`, `answer`, or any combination. Presence of the operation on the `ProviderDefinition` is the capability, because whether a provider can serve a slot must not depend on credentials resolving. _Avoid_: role, type, kind

**Provider definition**: One `ProviderDefinition` value with `name`, `label`, optional `connection`, `headers` usage and `options` declarations, and the `search` / `fetch` / `answer` operations it supports. Built-in providers and provider modules use the same shape. _Avoid_: adapter class, provider metadata

**Provider option**: A named string setting declared on a provider (`options`), with optional environment variables and a default. It resolves env → `options.<provider>.<option>` → default and is passed to calls as `context.options`. _Avoid_: providerOptions, model config

**Connection declaration**: A provider's `connection` field: which of `apiKey` / `baseUrl` it uses, whether each is required, the environment variables that may supply it, and a default. `baseUrl` is one declaration for every capability, or one per capability when the endpoints are separate services. An absent field means unsupported. _Avoid_: credential metadata, env-var fields

**Readiness**: Whether a provider's declared connection fields are satisfied: every required field resolves (including through a declared default), and no declared field resolves to an unusable value. Readiness drives the picker markers `(configured)`, `(no API key)`, `(no base URL)` and `(no valid base URL)`. _Avoid_: configured flag, setup state

**Reserved name**: A provider name that is already registered — a built-in, or a module that loaded earlier. A later module using it is skipped with a diagnostic. _Avoid_: replacement, override (reserved for the per-call parameter), shadow

**Default fetch provider**: The built-in `http` provider. It serves the `fetch` slot when nothing else does, receives the fetch fallback when a shared string names a provider that cannot fetch, and provides the pipeline behind a provider module's `fetchPage()`.

**Page fetcher**: The guarded HTTP → text/Markdown pipeline (`fetch/page.ts`), created from injected network ports: the transport and the resolver. The `http` provider and a fetch context's `fetchPage()` call the same pipeline; vendor-backed providers and a module's own API calls use `globalThis.fetch` instead. _Avoid_: HTTP client, fetcher (unqualified)

**Interceptor chain**: The URL specialists built for one load, held on the session rather than in module state. `web_fetch` consults the chain before any provider, and `/webbox status` reports it. _Avoid_: interceptor registry, global chain

**Slot resolution**: What one slot resolved to: `provider` (with `config`, `default` or `fallback` as its source), `disabled` (with `null` for an explicit `null` in the file, or `unset` for a slot nothing named and no default fills), or `invalid` (an unknown name or one without that capability). Only `provider` registers the tool.

**Per-call provider**: The `provider` parameter on `web_search`, `web_fetch` or `web_answer` that targets a provider for one call without changing configuration. It is offered only when another usable provider exists, so a single-provider setup carries no such parameter. _Avoid_: override

### Selection

**Provider slot**: A configured position — `search`, `fetch` or `answer` — each holding a provider name, an ordered provider chain (for `search` and `fetch`), or nothing. Only `search` and `fetch` have a default and accept the shared string form. _Avoid_: channel, lane, tool provider

**Provider chain**: An ordered list in a `search` or `fetch` slot: the first entry is primary, and later entries are fallbacks for eligible failures. An explicit per-call `provider` bypasses the whole chain. _Avoid_: provider sequence, retry list

**Search provider**: The provider or provider chain the `search` slot resolves to. _Avoid_: active provider, default provider

**Fetch provider**: The provider or provider chain the `fetch` slot resolves to. _Avoid_: extraction provider, active provider

**Custom request headers**: A user's `headers.<provider>` entry, split by the request it goes to: `api` for that provider's own endpoint, and `target` for the page being fetched (by origin, or `"*"`). The split keeps an API credential off a page the model chose. _Avoid_: extra headers, default headers

**Fallback**: Provider-chain failover to the next configured provider after an eligible failure. A shared-string fetch fallback is different: the slot resolves to `http` at selection time before any request. Configuration degradation is not fallback.

**Tool registration**: Whether `web_search`, `web_fetch`, `web_cached_content` and `web_answer` exist in the session at all, decided when the extension loads from which slots are configured. `web_cached_content` additionally requires the content cache to be enabled. A save that keeps the tool set updates each tool's binding immediately; a save that changes the set leaves the registered tools bound as they were until the next load. _Avoid_: active tools (Pi's session-wide set, which this extension does not touch), enable/disable

### Configuration and failure

**Content cache**: The opt-in persistent store of successful `web_fetch` bodies, keyed by candidate provider, URL and format and read through `web_cached_content`. Disabled by default; a cache hit never calls a provider. _Avoid_: HTTP cache, browser cache

**Guidance**: Per-tool prompt text overridable in the config file for `web_search` and `web_fetch` — `promptSnippet`, `promptGuidelines` or `description` — with each field falling back to its built-in default. `web_answer` always uses its built-in text. _Avoid_: prompt, instructions

**Degradation**: The failure posture: a broken config file reads as `{}`, a broken field is dropped alone, a broken provider module is skipped with a diagnostic, and none of them stops the tools. _Avoid_: fallback, resilience

**Provider diagnostic**: The record of a provider module that was skipped and why, listed by `/webbox status`. Import and export-read failures use a fixed phrase and never repeat another module's error text, which can carry a URL or a token. Contract violations name the offending field. _Avoid_: error, warning
