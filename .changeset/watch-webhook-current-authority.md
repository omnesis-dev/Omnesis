---
"@omnesis/gateway": patch
---

Hold queued Watch webhook firings when their connection or agent loses Watches access. Recheck current authority after DNS and before starting each request, preserve retry budgets and stale-claim fences while held, and keep other connections delivering behind held batches.
