---
"pi-webbox": minor
---

Providers accept configured request headers: `headers.<provider>.api` for the provider's own requests, `headers.<provider>.target` for the pages it fetches, keyed by origin or by `"*"`. A custom provider's `fetchPage()` can now fetch another URL, as text or Markdown, with request headers of its own.
