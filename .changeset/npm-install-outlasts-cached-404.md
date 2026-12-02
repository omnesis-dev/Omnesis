---
"omnesis": patch
---

The installer and `omnesis update` now keep trying a global install for about five and a half minutes when npm lists a just-published version but cannot download it yet, instead of giving up after a minute and a half. npm's download servers remember such a 404 for up to five minutes, so every attempt in that window failed even after the version became available. The install now waits 30 seconds, 60 seconds, then 2 minutes twice between its five attempts. Any other npm failure is still reported at once.
