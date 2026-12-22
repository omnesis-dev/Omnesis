---
"omnesis": minor
---

A new setting, `search.vector.compactRerank`, makes searches of a large index read less from disk and answer sooner, with the same results. The gateway keeps a small copy of each vector, written in the background, and uses it to leave out rows that cannot reach the results. It is off by default and takes about 1.3 KB of disk per indexed passage.
