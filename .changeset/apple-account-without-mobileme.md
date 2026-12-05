---
"omnesis": patch
---

Keep Apple sources working on macOS 27, which no longer lists the signed-in Apple Account in the preferences file Omnesis read. Apple discovery now reads the account from the macOS accounts database, where macOS 27 keeps it; that database needs the collector to have Full Disk Access, which the Apple sources already ask for. Without that access, discovery keeps the one account that collector already syncs instead of refusing its configured Apple sources with "Apple did not discover the configured account on this host"; a Mac that has never synced an Apple account still discovers `local`, and one that has synced several does not guess between them. Older macOS releases are unchanged.
