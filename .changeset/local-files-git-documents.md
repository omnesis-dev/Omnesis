---
"omnesis": patch
---

Local Files now indexes supported documents inside Git working trees, including repositories selected directly as folders. Git metadata stays excluded, along with secrets, build outputs, dependencies, and unsupported file types. Existing sources discover eligible files on their next sync without a resync.
