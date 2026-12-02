---
"omnesis": patch
---

A watch for mail "from someone other than me" now sees automated mail. Omnesis does not make a person out of an address that identifies nobody, such as a no-reply mailbox, so those messages reached watches with no sender at all and a filter on the sender could never match them. A watch event now keeps every role a document named, with no person attached where none was linked, so the message still counts as sent by someone who is not you.
