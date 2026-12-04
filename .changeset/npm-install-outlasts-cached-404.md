---
"omnesis": patch
---

The installer and `omnesis update` allow five global-install attempts for publication-lag failures, waiting 30, 60, 120 and 120 seconds between them. These pauses total five and a half minutes, in addition to the time npm itself takes, so a download-server 404 cached for up to five minutes can expire before the final attempt. Unrelated npm failures are still reported immediately.
