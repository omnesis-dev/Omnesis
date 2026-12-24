---
"omnesis": minor
---

Searches of a large index answer much sooner the first time you ask something, with the same results. The gateway now reads the passages a search scores on up to 8 threads at once, and keyword search stops reading once it has enough matches. The number of threads follows the memory that is free, and they stop when nobody is searching. Set `search.parallelReads.enabled` to `false` to turn them off.
