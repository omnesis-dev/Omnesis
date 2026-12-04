---
"omnesis": patch
---

The decision model can judge people-merge suggestions. With `gateway.backfill.mergeCandidates.judge` set to `enforce`, it asks whether both sides are individual people and whether they are the same person, merges clear matches as undoable rules, dismisses clear non-matches (different people, meeting rooms, role mailboxes, platform senders), and leaves the rest for you; `shadow` records its verdicts without acting. The default is `off`, which changes nothing. The cut points are settings under `gateway.backfill.mergeCandidates.judgeThresholds`, and every verdict is recorded in the decision ledger and shown on the portal's merge candidates and merge rules.
