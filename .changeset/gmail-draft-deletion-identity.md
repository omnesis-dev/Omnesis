---
"@omnesis/provider-google": patch
---

Preserve Gmail draft identities across collector upgrades, edits and in-place resyncs so unchanged drafts deleted for good do not return under a new identity. Retain existing draft namespace identities and protect sent mail when retiring legacy raw draft identities.

Disabling draft indexing removes tracked drafts without making draft requests. Older untracked copies can remain and may need manual removal.

Older collectors can discard the added identity tracking. Unrecorded older revision aliases cannot be reconstructed, and deleting a legacy raw draft identity for good can also suppress sent mail that retains that same message id.
