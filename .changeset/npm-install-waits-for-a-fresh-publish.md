---
"omnesis": patch
---

The installer and `omnesis update` retry publication-lag failures when npm lists a just-published version of Omnesis or a dependency but cannot serve it yet. This includes a missing tarball (404) and dependency metadata that temporarily reports the version as missing (ETARGET). Unrelated npm failures are reported immediately.
