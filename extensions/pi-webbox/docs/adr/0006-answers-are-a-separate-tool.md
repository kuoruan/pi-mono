# A grounded answer is a separate, opt-in tool

## Status

Accepted.

## Context

Grok and Gemini are built-in providers that do not return result rows. They search the web themselves, read whatever they pick, and answer in prose with a list of citations. Their responses have no title, URL and snippet per item: the text is a model's synthesis, and the sources are whatever the model cited.

The shapes considered were:

1. **Fold the answer into `web_search`** — return one `SearchResult` whose snippet is the answer. The result type stays one shape, but a `SearchResult[]` contract quietly becomes a second contract, a caller cannot tell an answer from a search result, and the cost of a call stops being visible in the tool name.
2. **A separate tool, on by default** — the contract stays honest, but a config written before the tool existed starts spending a vendor model call per invocation without anyone asking for it.
3. **A separate tool, registered only when the config names an answer provider.**

## Decision

**An answer is `web_answer`, a tool of its own, registered only when `provider.answer` names a provider.**

- **`SearchResult`, `SearchResponse` and the `web_search` output do not change.** An answer is `{ answer, citations }` — prose plus sources — not rows. Merging them would put multiple shapes through one type and one renderer.
- **The answer slot has no default, and the shared string form never enables it.** `{ "provider": "grok" }` registers no `web_answer`: a shared name says "one provider for search and fetch", and spending a model call is a different decision from choosing where to search. Only `{ "provider": { "answer": "grok" } }` turns the tool on.
- **The answer slot is a base-URL scope like search and fetch.** `ProviderTool` covers every capability, so a provider that declares a URL for `answer` — a self-hosted one, or a module of your own — is resolved, prompted and reported the same way. Grok and Gemini declare none: each vendor answers from a fixed endpoint, so `baseUrls` has nothing to resolve for them and their readiness is the key alone.
- **No fallback.** A failed or empty answer is reported by the provider that was called. It is not retried against another answer provider, and not downgraded to `web_search`: a paid call that failed should be visible, not silently replaced by a cheaper shape.
- **Citations are returned as received.** Gemini's are `vertexaisearch.cloud.google.com` redirect links, which Google's terms forbid shortening or resolving; resolving one here would also make this extension fetch a URL no one asked it to.
- **The answer is untrusted content, and the text says so.** The provider synthesizes over pages this extension never saw, so the envelope closes with a line marking it as vendor synthesis to verify against the citations. With no citations, the body says `(no sources cited)` and does not imply that the answer was verified.

Provider modules can answer too: a `ProviderDefinition` may declare an `answer` operation, its response is checked field by field like search and fetch, and its `connection` may declare a base URL for `answer`. A module's answer is untrusted content on the same terms as a built-in's — the tool's closing line says so whoever produced the text.

## Consequences

- A user who never configures `answer` sees no new tool, no new prompt unless `/webbox config` runs, and no vendor model spend.
- `/webbox config` prompts for the answer slot after search and fetch; its first row is `None (disables web_answer)`, so Enter keeps the tool off.
- `web_answer` has no `max_results`: the vendor decides how many sources to consult, and the slot decides who answers by default.
- The default model name is pinned by the adapter, not selectable per call, so billing is predictable unless the user opts in. A user may override it per provider through the declared `model` option (`options.<provider>.model`) or the provider's environment variable (`XAI_ANSWER_MODEL`, `GEMINI_ANSWER_MODEL`), and `/webbox status` reports the resolved value and source.
