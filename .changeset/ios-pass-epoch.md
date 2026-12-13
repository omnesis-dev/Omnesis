---
"omnesis": patch
---

On iPhone and iPad, keep a resync request from being overwritten by an earlier sync pass. When the gateway rejects outdated progress, the app stops reading and refreshes its position on the next sync. This protection requires a gateway that checks phone progress against the reset.
