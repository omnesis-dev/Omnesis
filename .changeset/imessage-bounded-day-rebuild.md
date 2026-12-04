---
"omnesis": patch
---

The iMessage source no longer stalls the collector on a long message history. When many conversation days change at once, for example when Messages downloads or offloads attachment files, a sync re-renders at most 200 of them, newest first, and later syncs take the rest. Each conversation's reactions are read once per sync instead of once per day, and the collector keeps answering the gateway between days, so other sources and the Sources page stay responsive. This optimization needs only a collector update, with no gateway update or from-scratch resync. Existing checkpoints resume in place; changes to metadata or attachment state can trigger a bounded background refresh of previously indexed days.
