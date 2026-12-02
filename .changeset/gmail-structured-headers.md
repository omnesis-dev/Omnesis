---
"omnesis": patch
---

Gmail messages and drafts carry their sender, recipients, Reply-To and labels as structured metadata (`fromAddress`, `toAddresses`, `ccAddresses`, `bccAddresses`, `replyTo`, `gmailLabels`). A message that is still a draft is indexed only as its `gmail-draft:` document, and an earlier copy of it as an ordinary message is removed on the next sync.
