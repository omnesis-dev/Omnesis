---
"omnesis": patch
---

A search the agent gives up on no longer keeps the searches behind it waiting. Searches waiting for a search worker are now withdrawn as soon as their caller gives up, and the next waiting search goes to whichever worker frees first. A search already running finishes in the background and its answer is discarded.
