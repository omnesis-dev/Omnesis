---
"@omnesis/gateway": patch
"omnesis": patch
---

Omnesis no longer notifies you that no agent handled a watch firing when the app that keeps the watch checks for firings itself. Such a firing waits for the app's next check, however long that takes.
