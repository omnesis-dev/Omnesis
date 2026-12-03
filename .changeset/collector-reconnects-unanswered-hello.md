---
"omnesis": patch
---

A collector whose connection to the gateway was never acknowledged after it sent its greeting now reconnects on a fresh connection after 30 seconds, instead of staying connected but unauthenticated until restarted.
