---
"omnesis": patch
---

Prevent Android queued-note cleanup from removing audio that is being captured or saved, even when filesystem timestamps appear older than the app's clock. An interrupted sync of older notes leaves the incoming recording intact.
