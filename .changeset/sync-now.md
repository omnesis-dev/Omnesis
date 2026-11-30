---
"omnesis": patch
---

`omnesis sources sync-now` syncs the named sources, or every source of a type, at once and waits for them to finish, joining a run already in progress instead of starting another. It reports each source's outcome and exits non-zero when one did not finish. The gateway serves it as `POST /admin/sync-now`; an older gateway tells the CLI to update it.
