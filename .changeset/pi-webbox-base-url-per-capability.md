---
"pi-webbox": minor
---

A connection can now declare a base URL per capability, so a provider whose search and fetch endpoints are separate services takes one URL each. Jina is the first: `JINA_SEARCH_URL` and `JINA_READER_URL` point `web_search` and `web_fetch` at the hosts you choose, defaulting to the vendor's.
