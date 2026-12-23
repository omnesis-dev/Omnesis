---
"omnesis": patch
---

An `omnesis` command always ends once it has finished. Until now a defect in Node could, rarely, leave it running without end after it had printed its result, which also stopped an update or a switch of installation method.
