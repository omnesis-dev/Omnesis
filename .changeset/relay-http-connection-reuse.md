---
"@omnesis/cloud-relay": patch
---

Reuse verified HTTP connections in the CLI and collector's paired gateway adapter, and spread out repeated tunnel reconnect attempts during outages. Interrupted requests are never replayed by the adapter.
