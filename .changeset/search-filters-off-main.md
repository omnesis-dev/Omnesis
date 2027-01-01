---
"omnesis": patch
---

A search that names a source or a person (`source:gmail`, `from:maya`) no longer holds up the rest of the gateway while it works out which documents the filter covers. That lookup now runs on a read thread, and listing the sources takes a few index lookups instead of a pass over every document. Results are unchanged.
