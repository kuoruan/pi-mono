# Developer docs

What `pi-webbox` does once the config is parsed: the contracts a provider must satisfy, the rules that decide which one runs, and the guard around fetching. Start with the file for what you are changing.

| File                                                   | Covers                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| [tool-internals.md](tool-internals.md)                 | result envelopes, fetch dispatch, truncation, the host guard, failure modes |
| [provider-resolution.md](provider-resolution.md)       | which provider runs, how its key and base URL resolve, slot errors          |
| [custom-providers.md](custom-providers.md)             | the module contract: operations, `connection`, loading, trust               |
| [native-batching.md](native-batching.md)               | native multi-URL fetch execution and the provider fetch seam                |
| [ADRs](../adr/0002-provider-selection-and-dispatch.md) | the decisions behind the provider model, one file per decision              |
| [../../GLOSSARY.md](../../GLOSSARY.md)                 | the preferred terms for the code and docs, and the alternatives to avoid    |

The user-facing side is [../providers.md](../providers.md), [../tools.md](../tools.md) and [../configuration.md](../configuration.md). Anything that changes a user's setup belongs there, not here.

## Layout

```
index.ts          the extension entry: loads the session, registers the tools and the command
src/cache/        persistent content cache for successful fetches
src/catalog/      provider catalog, types, module loading and contract validation
src/commands/     /webbox reports, config flow and subcommand surface
src/config/       config file, provider resolution/status, slot selection and draft edits
src/constants.ts  shared defaults and user-agent
src/extension.ts  load wiring: catalog, session, tools and command registration
src/fetch/        guarded page pipeline: transport, URL guard, interceptors, conversion, tool adapter
src/providers/    one adapter per built-in provider, plus shared adapter helpers
src/runtime/      provider call preparation and chain failure policy
src/search/       search request parsing and chain execution
src/session.ts    immutable load services and live tool bindings
src/support/      shared pieces: HTTP, URLs, proxies, headers, masking, size/duration parsing, PDF extraction
src/tools/        tool registrations, parameter schemas, output rendering and cached-content tool
```

Each module has one owner, and a fact shared across layers lives in the lower one: `src/support/` depends only on other support modules, shared constants, catalog types and third-party libraries, and `src/fetch/` never reaches into `src/tools/`.
