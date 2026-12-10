---
"pi-webbox": minor
---

Add `web_answer`, a tool that returns a vendor-synthesized answer with the sources it cites, backed by Grok, Gemini, or a provider module of your own — registered only when `provider.answer` names one, so an existing config gains no tool and no vendor model spend. Provider modules gain the `answer` capability on the same footing as search and fetch: its own key, its own `baseUrl` scope, and its own slot.
