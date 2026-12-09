---
"pi-webbox": patch
---

`web_fetch` now converts HTML pages whatever the media type's spelling: an uppercase `TEXT/HTML` header and an `application/xhtml+xml` body come back as text or Markdown instead of raw markup.
