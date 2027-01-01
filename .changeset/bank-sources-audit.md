---
"omnesis": patch
---

Bank sources hold up better when a bank misbehaves. Enable Banking no longer stores a transaction twice when the bank changes its identifier, keeps currency accounts that share one identity apart, and asks for the longest history a bank offers. With Enable Banking and Lunch Flow, one account that cannot be read is now a warning while the others keep syncing. Plaid recovers when a bank's data changes during the first sync, no longer keeps a pending transaction that has already posted, and no longer misses removed transactions after a balance outage.
