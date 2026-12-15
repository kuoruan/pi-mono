# Slots choose what runs; providers declare what they can do

## Status

Accepted.

## Context

One `provider` key has to answer distinct questions: which provider serves a request, and whether a tool exists at all. A single shared answer makes a fetch-only provider unusable: it cannot become the fetch provider without also becoming the search provider, which it cannot be. It also forces every tool to exist for a user who wants only one.

The plain HTTP → text pipeline needs the same treatment. Left as a dispatch branch rather than a provider, it cannot be selected, reported or delegated to.

## Decision

**A slot decides whether a tool is enabled; a provider decides who executes; a delegation decides what a module does.**

### Slots

`provider` accepts a shared string or a per-slot object, with distinct jobs:

- **A string is a shared choice** — "one provider for search and fetch". `"exa"` means Exa search and Exa fetch. When the shared provider has no `fetch` capability, the fetch slot resolves to the built-in `http` provider **at selection time, before any request**: `"brave"` is Brave search and `http` fetch.
- **An object is per-slot precision.** A slot may be:
  - **omitted** → that slot's default (`search` → `duckduckgo`, `fetch` → `http`);
  - **`null`** → that tool is not registered;
  - **a name** → that provider, which must have the slot's capability.

Only an explicit `null` disables a slot. An absent field, an absent key, `{}` and a blank value are defaults; an unknown name or a capability mismatch is a configuration error, never a fallback and never a silent substitution. A slot error does not affect the other slot and does not affect `/webbox`.

`{ "search": null, "fetch": null }` is valid: the next load registers neither tool, and `/webbox` — registered in every configuration — is the way back.

The shared-string fallback is the one place a capability gap is resolved for the user, and it exists only because a string cannot express a per-slot choice. It applies to `fetch` only: a shared name that cannot search is reported as an error on the search slot, because searching with a provider the user did not name is a worse outcome than a clear failure.

`/webbox status` reports each slot as the provider plus its source (`config`, `default`, or `fallback` with the name it fell back from), as `disabled`, or as the error. A fallback is never silent.

Provider selection comes from the config file alone. Each provider's own key and base-URL environment variables are unaffected.

### `http` is a provider

The plain-HTTP pipeline is a built-in, fetch-only provider named `http`: no `connection` (nothing to configure, nothing to prompt for, nothing that can be missing), implemented over the host's page fetcher (`fetch/page.ts`). The fetch picker lists only providers that can fetch, so a search-only provider cannot occupy the fetch slot.

`web_fetch`'s dispatch is therefore **interceptors → the selected provider**. Every slot that registers `web_fetch` names a provider that can fetch, so no branch has to guess between paths. A provider that implements `fetch` owns the answer: a failure, a cancellation or an empty result reaches the caller, and the host never issues another request for the same URL behind it.

Each `ProviderDefinition` declares its search, fetch and answer operations directly, so slot resolution reads the catalog instead of constructing an adapter or inspecting credentials.

### Calling an API and delegating the page

A module runs in this process, so it already has `globalThis.fetch`. The extension injects **no HTTP client**: a wrapper would carry no policy the module could not apply itself — it adds no credentials, it is not the guarded path, it does not extract text — while owing a public contract forever. Own-API calls are the module's own `fetch`, with the call's `signal` passed along.

The page pipeline is what a module cannot reasonably supply. `FetchCallContext` carries **`fetchPage(url, options?)`** for it: the host's page fetcher, with an explicit target URL, the call's `format` as the default, the call's cancellation and extracted text rather than a `Response`. `options` carries the parts of a page request a module plausibly needs — `format` and extra `headers` merged over the provider's configured `target` ones — because a module that had to reimplement HTTP for, say, a printable variant of the page would either duplicate the guard or skip it.

Cancellation stays the call's `signal`, so a delegation cannot outlive the tool call, and the `api` headers are never among the ones it sends, so a module's own credential cannot reach a page through it. The name still says what the member does — fetch _the page_ — rather than implying a general HTTP client.

`globalThis.fetch` and `fetchPage()` are separate verbs: the former calls the module's own service (the model's `url` is then request data), the latter is the only way to retrieve a page through the guarded pipeline. Delegation is a request the module makes and may be the call's first request; there is no declaration flag and no failure-fallback option. Worked examples live in [custom-providers.md](../dev/custom-providers.md).

The page fetcher (`PageFetcher`, `fetch/page.ts`) is what the `http` provider and this delegation call. It is created over injected network ports — the transport and the resolver — so it is the network boundary of the page path; it is not offered as a general request API. A load carries its own fetcher (`RegisterOptions.pageFetcher`), the fetch path hands it to the selected adapter, and a test submits its own ports rather than replacing modules.

### Registration and the session binding

Registration, not visibility, is how a slot becomes a tool: `registerTool()` has no counterpart, and `setActiveTools()` is a session-wide list this extension must not rewrite for itself. `/webbox` stays registered in every configuration as the recovery entry.

A tool registered at load keeps the provider bound to it in that load's session (`src/session.ts`), and the tools read the binding there. A save that keeps the tool set updates the binding in place and refreshes the provider enum of every registered schema-bearing tool (`web_search`, `web_fetch`, `web_answer`). A save that changes the tool set leaves the session untouched until the next load and says so: `/webbox` reports the pending set instead of pretending the change is live. Credentials are read per call either way.

## Considered options

- **Separate keys** (`provider` + `fetchProvider`) and **renamed keys** (`searchProvider`/`fetchProvider`): they need a precedence rule between sources, and buy nothing the single key's shapes do not.
- **Active-set toggling** (`setActiveTools()`, `defaultActive: false`, `exposure: "hidden"`): would make changes live, but writes to a list shared with the user's other tools and their own `--tools`/`defaultTools` choices, and `hidden` is not the same thing as unregistered.
- **Refusing `{ "search": null, "fetch": null }`**: leaves no way to want neither tool without uninstalling the extension.
- **A declaration flag for delegation** (a capability bit a provider sets to ask for the page pipeline): a second thing to keep true, where the only real question is which URL the module is asking about.

## Consequences

- `web_fetch` and `web_search` registration are independent decisions with provider / disabled / error states, not one shared scope.
- The `web_search` `provider` parameter offers the bound provider plus other search-capable, satisfied providers; `http` never appears there.
- `/webbox status` prints `search provider:`, `fetch provider:` and `answer provider:` lines, and distinguishes what is applied in the current session from what the next load will register.
- A wrongly typed field is not a slot error: the union schema fails, salvage drops the whole `provider` key, and every tool comes back on its default rather than one being silently disabled. Only a legal string is resolved as a slot.
- Strings keep their meaning: one that named a search-only provider for search and fetch fetches over `http`, and `/webbox status` says so.
