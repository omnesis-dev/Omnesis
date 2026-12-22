---
"@omnesis/platform": patch
"@omnesis/core": patch
---

Windows: a packaged Omnesis ships its private-file helper already compiled, so the first private file opens in well under a second instead of waiting for PowerShell to start and compile it.
