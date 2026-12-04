---
"@omnesis/provider-google": patch
---

Reconcile an indexed Gmail draft when it is sent or discarded between listing and reading it, while protecting ordinary sent mail. Keep its reconciliation bookmark when a successful reply is unreadable, so a later sync can update or remove the saved draft.

Preserve raw-message draft identities from released cursors during the first reconciliation after an upgrade, even when mail history has no changes. Only confirmed draft revisions that are not active identity anchors are eligible for raw-copy cleanup; ordinary sent mail is protected.
