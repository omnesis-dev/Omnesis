---
"omnesis": patch
---

A bank connected through Enable Banking that shares less than 90 days of transactions now syncs what it does share, instead of failing every time with `WRONG_TRANSACTIONS_PERIOD`. An account with no recent movement no longer hits the same error, and a short age limit no longer makes every sync fetch the whole 90 days again.
