---
"omnesis": patch
---

When a gateway service is stopped, `omnesis update --backup` now follows the database paths in its service settings and .env file. A missing external database stops the update before it can proceed with an incomplete backup.
