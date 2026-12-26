---
"@omnesis/provider-google": patch
"@omnesis/provider-imap": patch
---

Gmail with a history limit no longer leaves out mail from the first hours of its first day. An IMAP server that turns a login away because it is busy is tried again, instead of asking you to sign in again.
