---
"@omnesis/provider-google": patch
---

Remove an indexed Gmail draft when it is sent or discarded between listing and reading it. Keep its reconciliation bookmark when a successful reply is unreadable, so a later sync can update or remove the saved draft.

Retire the obsolete raw-message copy when a saved draft is first reconciled after an upgrade, even when mail history has no changes. Only confirmed draft messages are eligible for this cleanup.
