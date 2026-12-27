---
"omnesis": patch
---

Adding a source, signing in or syncing no longer fails with "Couldn't connect" when its computer's connection to the gateway drops for a moment, for example while it moves from the relay to the home network. The gateway waits a few seconds for the computer to come back, and a request it had already received is answered then instead of being lost.
