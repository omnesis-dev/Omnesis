---
"omnesis": patch
---

When a collector updates before its gateway, the older gateway may store only the first part of a long Slack day. After the gateway updates, the collector now sends every part again even if no messages changed.

If the collector has to pause a source while recovering missing document parts, it resumes at the last saved page. Previously a rate limit or timeout could send it back to the start every time.
