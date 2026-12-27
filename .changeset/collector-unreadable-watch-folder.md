---
"omnesis": patch
---

On Linux, a folder inside a watched source that Omnesis may not read no longer stops the collector: the rest of the source stays watched, and the folder is followed again once it can be read.
