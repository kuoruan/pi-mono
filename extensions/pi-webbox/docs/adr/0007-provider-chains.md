# Provider chains and typed-error fallback

## Status

Accepted.

## Context

A provider owns the answer for a call: keeping that single-owner rule avoids duplicate requests, surprise vendor billing and silent replacement of a configured backend. Some users still want a controlled second attempt when the configured provider fails retryably, and the same need applies to both search and fetch.

Always retrying would break the single-provider contract and could hide configuration, request, guard or cancellation failures. String matching on errors would also make fallback fragile and turn unrelated failures into retries.

## Decision

**`provider.search` and `provider.fetch` accept an ordered provider list, classified by typed errors.**

- A string slot is a one-provider chain and behaves exactly as before; an ordered list makes its first entry primary and the rest fallbacks. `answer` stays single-provider.
- Only retryable network/HTTP failures, provider errors, and short HTML extraction from the local `http` provider are eligible (`http` text under 200 characters is `content-quality`).
- Configuration errors (including missing credentials on a chain entry), invalid requests, guard refusals, unsupported content and cancellation are never swallowed by fallback. An explicit per-call `provider` and a fetch interceptor hit bypass the chain.
- Search filters are validated against every provider in the chain before any request; an unsupported filter fails rather than silently changing provider.
- Errors carry typed categories (`cancelled`, `configuration`, `invalid-request`, `guard-refused`, `retryable-network`, `retryable-http`, `http-error`, `content-quality`, `unsupported-content`, `provider-error`) rather than being inferred from message text.
- Fallback reports `details.fallbackUsed`, structured `details.attempts` and a visible note in the tool text. An all-failed fetch chain summarizes every attempt; batch search records per-query attempts.
- Empty lists, duplicate names, unknown names and entries lacking the slot's capability are slot errors shown by `/webbox status` and refused before a call starts. `/webbox status` reports each fallback's readiness.
- Content cache lookups use the candidate provider's key, so a fallback never reuses another provider's cached entry.

## Consequences

- Default behavior is unchanged when a slot names a single provider.
- A chain is explicit about every provider that may be contacted and about which provider actually answered.
- Tests can assert fallback decisions against error categories and attempt records without parsing messages.
