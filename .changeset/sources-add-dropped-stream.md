---
"omnesis": patch
---

`omnesis sources add` no longer fails when the sign-in's event stream drops: it reads the flow's state from the gateway and carries on, and stops once the flow has finished.
