---
"omnesis": patch
---

The installer and `omnesis update` no longer fail when npm lists a just-published version of Omnesis or one of its dependencies but cannot download it yet. For a few minutes after a publish, npm can answer such a download with a 404 (or report the version as missing, ETARGET); the global install now waits 30 seconds and tries again, then 60 seconds, before it reports npm's error. Any other npm failure is reported at once, as before.
