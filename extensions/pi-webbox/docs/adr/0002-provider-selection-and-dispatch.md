# 2. Slots choose what runs; providers declare what they can do

## Status

Accepted.

## Context

One `provider` key has to answer two different questions: which backend serves a request, and whether a tool exists at all. Sharing one answer between `web_search` and `web_fetch` makes a fetch-only backend unusable — it cannot become the fetch provider without also becoming the search provider, which it cannot be — and forces both tools to exist for a user who wants one.

The plain HTTP → text pipeline needs the same treatment. Left as a dispatch branch rather than a provider, it cannot be selected, reported or delegated to.

## Decision

**A slot decides whether a tool is enabled; a provider decides who executes; a delegation decides what a module does.**

### Slots

`provider` accepts two shapes with distinct jobs:

- **A string is a shared choice** — "one provider for both tools". `"exa"` means Exa search and Exa fetch. When the shared provider has no `fetch` capability, the fetch slot resolves to the built-in `http` provider **at selection time, before any request**: `"brave"` is Brave search and `http` fetch.
- **An object is per-slot precision.** A slot may be:
  - **omitted** → that slot's default (`search` → `brave`, `fetch` → `http`);
  - **`null`** → that tool is not registered;
  - **a name** → that provider, which must have the slot's capability.

Only an explicit `null` disables a slot. An absent field, an absent key, `{}` and a blank value are defaults; an unknown name or a capability mismatch is a configuration error, never a fallback and never a silent substitution. A slot error does not affect the other slot and does not affect `/webbox`.

`{ "search": null, "fetch": null }` is valid: the next load registers neither tool, and `/webbox` — registered in every configuration — is the way back. Every other way of leaving a slot empty means "default", so refusing this shape would leave uninstalling the extension as the only way to want nothing.

The shared-string fallback is the one place a capability gap is resolved for the user, and it exists only because a string cannot express a per-slot choice. It applies to `fetch` only: a shared name that cannot search is reported as an error on the search slot, because searching with a backend the user did not name is a worse outcome than a clear failure.

`/webbox status` reports each slot as the provider plus its source (`config`, `default`, or `fallback` with the name it fell back from), as `disabled`, or as the error. A fallback is never silent.

Provider selection comes from the config file alone. Each provider's own key and base-URL environment variables are unaffected.

### `http` is a provider

The plain-HTTP pipeline is a built-in, fetch-only provider named `http`: no `connection` (nothing to configure, nothing to prompt for, nothing that can be missing), implemented over the host's page fetcher (`fetch/page.ts`). The fetch picker lists only providers that can fetch, so a search-only provider cannot occupy the fetch slot.

`web_fetch`'s dispatch is therefore **interceptors → the selected provider**. Every slot that registers `web_fetch` names a provider that can fetch, so no branch has to guess between paths. A provider that implements `fetch` owns the answer: a failure, a cancellation or an empty result reaches the caller, and the host never issues another request for the same URL behind it.

`ProviderMeta` carries a `capabilities: { search, fetch }` flag set, so slot resolution reads the catalog instead of constructing an adapter or inspecting credentials.

### Calling an API and delegating the page

A module runs in this process, so it already has `globalThis.fetch`. The extension injects **no HTTP client**: a wrapper would carry no policy the module could not apply itself — it adds no credentials, it is not the guarded path, it does not extract text — while owing a public contract forever. Own-API calls are the module's own `fetch`, with the call's `signal` passed along; that request is the module's, not the path `web_fetch` takes for the model's URLs.

The page pipeline is what a module cannot reasonably supply. `CustomFetchContext` carries **`fetchPage()`** for it: the host's page fetcher, taking this call's `url`, `format` and cancellation as its defaults and returning extracted text, not a `Response`. The options are the parts of a page request a module plausibly needs — `url`, `format`, and extra `headers` merged over the provider's configured `target` ones — because a module that had to reimplement HTTP for, say, a printable variant of the page would either duplicate the guard or skip it. Cancellation stays the call's `signal`, so a delegation cannot outlive the tool call, and the `api` headers are never among the ones it sends, so a module's own credential cannot reach a page through it. The name still says what the member does — fetch _the page_ — rather than implying a general HTTP client.

`globalThis.fetch` and `fetchPage()` are separate verbs: the former calls the module's own service (the model's `url` is then request data), the latter is the only way to retrieve a page through the guarded pipeline. Delegation is a request the module makes and may be the call's first request; there is no declaration flag and no failure-fallback option. Worked examples live in [custom-providers.md](../custom-providers.md).

The page fetcher (`PageFetcher`, `fetch/page.ts`) is what the `http` provider and this delegation both call. It is created over two injected network ports — the transport and the resolver — so it is the network boundary of the page path; it is not offered as a general request API. A load carries its own fetcher (`RegisterOptions.pageFetcher`), the fetch path hands it to the selected adapter, and a test submits its own ports rather than replacing modules.

### Registration and the session binding

Registration, not visibility, is how a slot becomes a tool: `registerTool()` has no counterpart, and `setActiveTools()` is a session-wide list this extension must not rewrite for itself. `/webbox` stays registered in every configuration as the recovery entry.

A tool registered at load keeps the provider bound to it in that load's session (`src/session.ts`), and the tools read the binding there. A save that keeps the tool set updates the binding in place — `web_search` is re-registered because its provider enum is part of its schema, `web_fetch` reads the new binding as it runs. A save that changes the tool set leaves the session untouched until the next load and says so: `/webbox` reports the pending set instead of pretending the change is live. Credentials are read per call either way.

## Considered options

- **Two keys** (`provider` + `fetchProvider`) and **renamed keys** (`searchProvider`/`fetchProvider`): both need a precedence rule between two sources, and neither buys anything the single key's two shapes do not.
- **Active-set toggling** (`setActiveTools()`, `defaultActive: false`, `exposure: "hidden"`): would make changes live, but writes to a list shared with the user's other tools and their own `--tools`/`defaultTools` choices, and `hidden` is not the same thing as unregistered.
- **Refusing `{ "search": null, "fetch": null }`**: leaves no way to want neither tool without uninstalling the extension.
- **A declaration flag for delegation** (a capability bit a provider sets to ask for the page pipeline): a second thing to keep true, where the only real question is which URL the module is asking about.

## Consequences

- `web_fetch` and `web_search` registration are two independent decisions with three states each (provider / disabled / error), not one shared scope.
- The `web_search` `provider` parameter offers only search-capable, satisfied providers; `http` never appears there.
- `/webbox status` prints a `search provider:` and a `fetch provider:` line, and distinguishes what is applied in the current session from what the next load will register.
- A wrongly typed field is not a slot error: the union schema fails, salvage drops the whole `provider` key, and both tools come back on their defaults rather than one tool being silently disabled. Only a legal string is resolved as a slot.
- Strings keep their meaning: one that named a search-only provider for both tools fetches over `http`, and `/webbox status` says so.
