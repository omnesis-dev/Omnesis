---
"omnesis": patch
---

Mail folders and attached emails are read with postal-mime 4. A header given twice now counts the first time instead of the last, recipients spread over several `To` or `Cc` lines keep their order, and a malformed or deeply nested message can no longer slow parsing down.
