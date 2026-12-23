---
"omnesis": patch
---

Searches narrowed to a person, a source, a type or a date answer sooner. Searches for a person's documents no longer read every keyword match from disk, and the threads that share a search's reads now also serve filtered searches, searches by an agent limited to some of your data, and dates named in a question. The results are the same.

A number after `#`, as in `PR #4821`, is now searched as text. It was read as a tag, so the search usually found nothing. Use `tag:4821` for a tag that is a number.
