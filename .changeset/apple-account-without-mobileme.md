---
"omnesis": patch
---

Keep Apple sources working on macOS 27, which leaves the iCloud account list that Omnesis read empty even while iCloud is signed in. When macOS names no iCloud account, Apple discovery now keeps the one account that collector already syncs instead of refusing its configured Apple sources with "Apple did not discover the configured account on this host"; a Mac that has never synced an Apple account still discovers `local`, and one that has synced several does not guess between them.
