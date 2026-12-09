---
"omnesis": patch
---

Restore Apple account discovery when MobileMeAccounts names no account by reading the macOS accounts database with Full Disk Access. Named sources pause without changing indexed data or sync positions when the account is signed out, unavailable, or ambiguous, and resume when it can be verified again. Existing local sources continue syncing with their original document identities when an email is discovered.
