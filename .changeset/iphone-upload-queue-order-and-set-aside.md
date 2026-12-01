---
"omnesis": patch
---

The iPhone app delivers each source's waiting uploads in the order they were queued, whatever the clock says: two pages queued in the same millisecond, or after the phone's clock stepped back, no longer reach the gateway out of order. Uploads already waiting when the app updates keep their place, ahead of everything queued since. Batches the gateway keeps refusing are no longer deleted to make room for newer ones: the phone keeps up to 25 of them (20 MB) for 30 days, a further refused batch waits in the upload queue until the user discards the set-aside data, and the warning on the Sources screen and in Settings says how many wait that way.
