---
"@omnesis/provider-google": patch
---

Preserve Gmail draft identities across collector upgrades, edits and in-place resyncs so unchanged drafts deleted for good do not return under a new identity. Retain existing draft namespace identities and protect sent mail when retiring legacy raw draft identities.
