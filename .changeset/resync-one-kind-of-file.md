---
"omnesis": minor
"@omnesis/provider-apple": minor
"@omnesis/provider-google": minor
"@omnesis/provider-imap": minor
"@omnesis/provider-local-files": minor
"@omnesis/provider-maildir": minor
"@omnesis/provider-outlook": minor
"@omnesis/provider-telegram": minor
"@omnesis/provider-whatsapp": minor
---

A resync can read only the pictures or only the PDFs of a source again: `omnesis sources resync <id> --only pictures`. Pictures synced before small copies were kept gain one, and PDFs that were left out gain their text. Nothing is deleted, and the source goes on syncing from where it was. Where a source cannot read them alone, everything is read again in place and Omnesis says so.

A resync no longer loses text it had read before. When a file cannot be downloaded or its text cannot be read this time, the fuller version already stored stays.
