---
"omnesis": patch
---

Keyword search on a large corpus no longer falls back to slow on-disk ranking for hours after a burst of indexing. The in-memory keyword index gave up following new and changed chunks once too many piled up, and was only rebuilt by the regular 2%-of-the-corpus or 6-hour checks, so searches took tens of seconds until then. It now asks for a rebuild once its pending changes reach half of what it can hold, and again if it gives up anyway, and the gateway rebuilds promptly, spacing rebuilds by at least as long as the last one took. Each give-up is logged with its reason and numbers.
