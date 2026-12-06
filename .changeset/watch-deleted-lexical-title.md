---
"omnesis": patch
---

A watch on deleted documents that matches literal terms is told those terms can only meet the deleted document's title, since its body is gone. An exact literal match on deletions is refused, because the title alone cannot prove the document contained the term.
