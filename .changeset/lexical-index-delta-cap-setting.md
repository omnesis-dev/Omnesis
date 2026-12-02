---
"omnesis": patch
---

The in-memory keyword index's cap on changed text between rebuilds is now a setting, `search.lexicalIndex.deltaMaxPostings` (default 2000000, from 100000 to 50000000). Past half of it the index rebuilds; past all of it keyword search ranks from disk until the rebuild lands. Each search worker and the main thread hold their own copy at about 20 MB per million postings. Raise it on a corpus where many documents change at once; it takes effect when the gateway restarts. With the setting unset, nothing changes.
