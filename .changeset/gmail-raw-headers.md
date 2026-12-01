---
"omnesis": patch
---

Gmail messages and drafts keep their complete non-transport headers, such as List-Unsubscribe, Auto-Submitted, Precedence and List-Id, in `extra.rawHeaders`. Mail indexed before this change carries them once it is read again, for example by a resync.
