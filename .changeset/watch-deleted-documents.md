---
"omnesis": minor
---

A watch can now react to something being removed. When a source reports an item gone, such as a cancelled calendar event or a deleted message, the gateway records what the item last looked like and the watch journal carries it as a `deleted` document event, alongside `created` and `updated`. A watch matches it by source, type, title, metadata and people; it cannot be combined with a semantic match, because nothing is left to compare against. Removing a source or resyncing it from scratch produces no such events.
