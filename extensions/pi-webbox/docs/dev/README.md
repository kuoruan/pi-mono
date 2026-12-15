# Developer docs

What `pi-webbox` does once the config is parsed: the contracts a provider has to satisfy, the rules that decide which one runs, and the guard around fetching. Start with the file that matches what you are changing.

| File                                                   | Covers                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| [tool-internals.md](tool-internals.md)                 | result envelopes, fetch dispatch, truncation, the host guard, failure modes |
| [provider-resolution.md](provider-resolution.md)       | which provider runs, how its key and base URL resolve, slot errors          |
| [custom-providers.md](custom-providers.md)             | the module contract: methods, `connection`, loading, trust                  |
| [ADRs](../adr/0002-provider-selection-and-dispatch.md) | the decisions behind the provider model, one file per decision              |
| [../../GLOSSARY.md](../../GLOSSARY.md)                 | the terms the code and docs use, with what to call them instead             |

The user-facing side is [../providers.md](../providers.md), [../tools.md](../tools.md) and [../configuration.md](../configuration.md). Anything that changes a user's setup belongs there, not here.

## Layout

```
index.ts          the extension entry: loads the session, registers the tools and the command
src/catalog/      the built-in provider catalog, its types, and user module loading
src/config/       the config file, resolution, readiness, and provider instantiation
src/fetch/        the guarded page pipeline: transport, URL guard, interceptors, conversion
src/providers/    one adapter per built-in provider, plus the shared adapter helpers
src/support/      small shared pieces: HTTP, URLs, proxies, header merging, masking
```

Each module has one owner, and a fact shared across layers lives in the lower one: `src/support/` imports only other support modules plus the shared constants and catalog types, and `src/fetch/` never reaches into `src/tools/`.
