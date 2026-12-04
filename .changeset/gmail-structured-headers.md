---
"omnesis": patch
---

Gmail messages and drafts carry their sender, recipients, Reply-To and labels as structured metadata (`fromAddress`, `toAddresses`, `ccAddresses`, `bccAddresses`, `replyTo`, `gmailLabels`). Drafts keep their established indexed identity, including legacy raw message ids, so adding this metadata does not bypass a permanent deletion by moving the same draft to a new identity. Older untracked duplicate copies cannot always be identified for cleanup.
