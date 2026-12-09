---
"pi-webbox": minor
---

Outbound requests can now go through a proxy, configured per path: `api` for a provider's own endpoint and `fetch` for page fetching, each `"direct"`, `"env"` for the standard proxy variables, or a proxy URL. A proxied page fetch keeps the static URL checks but gives up address resolution and pinning, which `/webbox status` reports.
