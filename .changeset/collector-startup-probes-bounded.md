---
"omnesis": patch
---

A collector starting up no longer waits forever on a gateway connection that was accepted but never answered: each start-up check of the gateway gives up after a bounded time and asks again on a fresh connection.
