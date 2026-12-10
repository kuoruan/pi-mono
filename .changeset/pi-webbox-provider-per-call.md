---
"pi-webbox": minor
---

`web_fetch` and `web_answer` accept the per-call `provider` parameter `web_search` already had, so one call can use another configured backend. `web_fetch` also reports which provider fetched the page, in `details.backend`.
