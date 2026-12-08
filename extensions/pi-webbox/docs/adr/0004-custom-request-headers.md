# 4. Custom request headers are configured per provider and scoped by request

## Status

Accepted.

## Context

Providers reach two kinds of host: their own API endpoint, and — for `http` and for a module that delegates — the page the model asked to read. Deployments behind an authenticating proxy, or an API that wants an extra identifying header, need headers the built-in adapters do not send.

A single header map per provider would carry the same credential to both. A page URL is chosen by the model, so headers sent there are sent to whatever host the model names; an API credential must not be among them.

## Decision

**A provider's headers are split by the request they belong to**, and the split is the safety boundary:

```json
{
  "headers": {
    "tavily": {
      "api": { "X-Integration": "acme" },
      "target": { "*": { "X-Proxy-Token": "…" }, "https://intranet.example.com": { "Cookie": "…" } }
    }
  }
}
```

- `api` goes to that provider's own requests — built-in adapters, and a module's own calls as `creds.headers.api`.
- `target` goes to the page, by origin or by `"*"`, and only through the built-in page pipeline (`http`, and `fetchPage()`). `"*"` is an explicit opt-in to send those headers to any URL fetched this way.

Four rules make the pair safe to hand to a caller:

1. **Merge, don't append.** A configured header replaces the client's own of the same name, case-insensitively. The client's authentication stays in place unless it is deliberately replaced, and one name never reaches the wire twice.
2. **A replacement is not a credential.** Custom headers do not satisfy `connection.apiKey.required` and are not prompted for: readiness keeps one source of truth. `/webbox status` reports their counts, which is a different question from whether the provider is ready.
3. **Validate where the value enters.** A name must be an RFC 9110 field name, a value may not contain CR or LF, and the transport's own names (`host`, `content-length`, `connection`, `transfer-encoding`) are refused. A bad entry is dropped and counted, never echoed.
4. **Scope every hop.** A page fetch resolves `target` headers for the hop's own origin, so a redirect receives only what is configured for where it lands. A vendor request carrying `api` headers follows its redirects inside the extension, and past the first hop that leaves the endpoint's origin sends only what describes the request — not the `Authorization`/`Cookie` a client would drop, and not a key an adapter happens to name something else.

There is no global `"*"` provider entry, no environment variable and no tool parameter for headers: each would either widen where a credential can travel or put it in the model's hands.

## Consequences

- A user module reads `creds.headers.api`; the host applies `target` headers itself, so a module cannot leak its own credential to a page by delegating. Headers a module passes to `fetchPage()` for one request merge over the configured ones, and an unusable one throws: module code is validated where it is written, not tolerated like a hand-edited file.
- `/webbox config` does not edit headers — they are documented JSON only.
- Two header names that differ only by case are one header: the first spelling is sent and the rest counts as dropped.
