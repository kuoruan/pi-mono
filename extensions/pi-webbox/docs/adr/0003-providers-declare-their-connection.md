# Providers declare their connection

## Status

Accepted.

## Context

The consumers that need the same answer about a provider's credentials include the resolver, the `/webbox config` prompts, the picker's readiness markers, the `/webbox status` report and the pre-call check. When each derives it from separate flat metadata fields, nothing ties a field to the consumer that reads it, so the fields can disagree with each other and with the provider's own behavior.

A user module cannot participate in `/webbox` at all without a declaration, and a provider that supplies its own endpoint needs the same declaration as a built-in: whether a key is required, whether a base URL is required, and where each may come from.

## Decision

**One declaration.** A provider may declare a `connection`:

```ts
connection?: {
  apiKey?: { required: boolean; env?: readonly string[] };
  baseUrl?:
    | { required: boolean; env?: readonly string[]; default?: string }
    | {
        search?: { required: boolean; env?: readonly string[]; default?: string };
        fetch?: { required: boolean; env?: readonly string[]; default?: string };
        answer?: { required: boolean; env?: readonly string[]; default?: string };
      };
}
```

Built-in providers and user modules use the same field, read by the same resolver. The declaration is the single source of truth for every consumer:

- **resolution** — `env` in declared order, then `apiKeys.<name>` / `baseUrls.<name>`, then `default`, each result reported with its source;
- **`/webbox`** — prompts follow the declaration: URL then key, in that order, only for declared fields. Empty keeps, a single `-` clears, cancelling abandons the save. A field supplied by the environment is announced instead of asked for, since a typed value would be shadowed;
- **readiness** — a provider is `(configured)` when every required field resolves; a declared default satisfies a required base URL. Otherwise the marker names what is missing;
- **`/webbox status`** — resolved value, source and missing fields per provider;
- **before the call** — a missing required field throws `Provider "<name>" needs an API key (set KEY_ENV). Run /webbox config to configure it.` before the provider runs, and only when the provider is the one that answers.

An absent field means unsupported: no prompt, no injection, no readiness requirement.

**A base URL can be declared per capability.** The declaration is either one object covering every capability, or `{ search?, fetch?, answer? }` for a provider whose endpoints are separate services. Jina is the case it exists for: it searches and reads through separate services on separate hosts, so one URL for the provider would be wrong for one of them. Everything that consumes a base URL takes the tool with it — resolution, readiness, `/webbox config`, `/webbox status` — and a capability with no declaration resolves to no URL rather than to the other capability's. The config file follows: `baseUrls.<name>` is a string for the shorthand, or an object naming each capability. The single-object form stays the default because splitting costs a prompt and a status line per URL, which is noise for a provider whose endpoints share one instance.

**An unusable value keeps its tier.** A base URL that is not http(s) is reported with the tier that supplied it — `/webbox` refuses to save one, readiness and the picker mark the provider, `/webbox status` says `invalid`, and the pre-call check refuses — instead of falling through to the next tier. The report and the prompts never echo a base URL at all: `/webbox status` prints `set`, `unset` or `invalid` with the source, and a prompt says whether a URL is stored.

**Prompts follow the declaration.** Ollama declares a base URL and an optional key like any other provider, SearXNG only a base URL, so there is no per-provider prompt callback, no separate per-provider setup-flow module and no generic config-UI types.

**Names are identifiers, not slots.** Built-in provider names are reserved, and so is the name of any module loaded earlier. A colliding module is skipped with `duplicate provider name "<name>"`. Overriding a built-in's wire format is done by shipping the transport under its own name and selecting it, so the config file always shows which implementation runs.

**The module boundary validates.** A provider module's return value is checked at the host boundary: search returns `{ results: [{ title, url, snippet }] }`, fetch returns a `FetchResponse` or a valid outcome envelope, and answer returns `{ answer, citations }`. An empty `results` array is success; a missing field, `null` or a wrong type is a contract error naming the provider and the field, never the payload or the credentials. A rejected request stays an execution failure. `signal` is cooperative — a provider that ignores it is not policed.

**Interceptors keep first refusal.** `web_fetch` hands the provider to the pipeline as a thunk, resolved at most once and only after the URL interceptors have declined, so a credential gap cannot pre-empt a specialist that would have answered the URL.

## Considered options

- **Per-provider prompt callbacks**: let each provider run its own sequence, but make the prompts a property of the code rather than of a declaration, cannot be reused by the picker or `/webbox status`, and leave a module with no way in.
- **Flat credential metadata** (`envVar`, `fallbackEnvVar`, `baseUrlEnvVar`, `defaultBaseUrl`): no nesting, but every consumer re-derives independent facts and nothing keeps them consistent.
- **Silent tier fall-through for an unusable value**: one fewer error state, at the cost of a typo selecting a different endpoint without a word.

## Consequences

- One field, every consumer, no drift: `/webbox`, `/webbox status` and the tools cannot disagree about what a provider needs.
- A provider module can be configured interactively without implementing anything beyond `connection`.
- Reserved names make collisions visible instead of silent; a namespace is not a way to change a built-in's behavior.
- Providers that need something the declaration cannot express (a token exchanged for a session, a required second URL) ask for it inside their own method and report the failure themselves.
- `web_fetch` cannot "recover" from a fetch provider's error; the error reaches the caller, which is what lets it decide (see [0002](0002-provider-selection-and-dispatch.md)).
