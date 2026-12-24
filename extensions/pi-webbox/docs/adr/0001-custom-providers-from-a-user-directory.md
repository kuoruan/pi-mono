# User-authored providers load from a directory of modules

## Status

Accepted.

## Context

`pi-webbox` ships its built-in providers from a static catalog (`BUILTIN_PROVIDERS` in `src/catalog/registry.ts`). Adding one means editing the package: the provider definition and the catalog entry.

Editing the package is the wrong answer when a provider someone wants does not exist in the catalog and cannot be expressed by pointing a built-in adapter at a compatible endpoint. The remaining options push the work onto us (write the adapter) or onto the user (write and install a whole extension to hand one object to `registerWebTools`).

## Decision

A provider may be a user-authored module in `<agent-dir>/webbox/providers/` (`~/.pi/agent/webbox/providers/`). The directory is scanned at extension load, first level only, `.ts`/`.mts`/`.js`/`.mjs`, excluding `*.d.ts`, dotfiles, `_`-prefixed files and `node_modules`, in filename order.

Each module is imported with `jiti` (`moduleCache: false`) and must default-export a `ProviderDefinition` object (a CommonJS `module.exports = {…}` counts as the default) — a plain object, a class instance, or the result of the optional `defineProvider()` identity helper. It declares `name`, `label`, an optional `connection`, optional `headers` usage, optional string `options` declarations, and at least one of a `search` operation (`{ filters?: { supportedKeys, validate? }, run(query, context) }`), a `fetch` operation (`{ run(url, format, context) }` or `{ maxBatch, runMany(urls, context) }`, optionally with `quality`) or an `answer` operation (`{ run(query, context) }`). Built-in providers use the same `ProviderDefinition` shape. Every call context carries `creds: { apiKey?, baseUrl?, headers? }` (the header split is [0004](0004-custom-request-headers.md)'s), `runtime`, and `options` (the provider's declared string options); fetch contexts additionally carry `fetchPage`.

The loader reads and snapshots each operation's fields once under a per-file boundary and binds its functions to the exported provider object, so `this` and class private fields resolve, and a property read that would throw later cannot fail assembly. `ProviderDefinition` requires at least one of these operations at the type level, and the loader rejects an untrusted module that declares none of them.

Credentials come from the same resolver as built-ins: the module declares what it needs in `connection`, and the loader resolves the declared environment variables, `apiKeys.<name>` / `baseUrls.<name>` and the declared default per call, so `/webbox status`, the picker's readiness markers and the tools cannot disagree. The declaration and its consumers are recorded in [0003](0003-providers-declare-their-connection.md).

A module whose `name` is already taken — by a built-in or by an earlier file — is skipped with `duplicate provider name "<name>"`; it never replaces what is registered. A module that fails to import, exports the wrong shape or declares no capability is skipped the same way, never fatally, matching `salvageConfig`'s per-field degradation.

`jiti` is a runtime dependency. It is what Pi itself uses to load extensions, so authoring a provider module and authoring a Pi extension load TypeScript the same way.

## Considered options

- **Declarative config-only providers** (request/response mapping in `config.json`): no code execution, but a DSL large enough for arbitrary wire shapes, and no way to express vendor-specific status hints or response quirks. Solves a smaller problem at a bigger cost.
- **Consumer registration** (`registerWebTools(pi, { providers })`): no new loader, but the user must author, discover and trust a full extension, and its credentials would live outside webbox's config. Moves the work instead of removing it.
- **Alias/relay of a built-in adapter**: tens of lines, but only covers endpoints that already speak a built-in vendor's wire format. Sufficient for that case, not for the feature.

## Consequences

- Provider modules are trusted code with full Node privileges, in the user's own agent directory. The docs say so rather than sandboxing it; the directory sits outside Pi's extension-discovery scan, so nothing there runs except through this loader.
- The module contract is public API: the package root exports the host default entry, `defineProvider`, `ProviderDefinition`, and the operation, context and connection types a module is written in. The registration surface (`registerWebTools`, `RegisterOptions`) and interceptor transport exports (`createInterceptorChain`, `InterceptorChain`, `GitHubInterceptor`, `UrlInterceptor`) stay internal because the package is loaded only by Pi; `PageFetcher` and `PageRequestOptions` remain exported because provider runtime signatures reference them. `tests/public-api.test.ts` pins the root exports.
- Edits take effect at the next load. The messages and docs promise a restart and nothing else.
- The loader adds another source of providers, so every selection surface merges the sources without another precedence rule.
- A reserved name keeps the config file honest: `provider: "brave"` always means the built-in, so changing which implementation runs means writing a different name there.
- The catalog is a value returned by the load, not module-level state: the extension factory builds one and passes it to the tools, the picker and `/webbox status`. Loads in one process cannot read each other's providers, so a module edited between loads takes effect for the new load alone.
