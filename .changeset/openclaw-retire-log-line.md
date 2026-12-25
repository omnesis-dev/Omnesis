---
"omnesis": patch
---

`omnesis connect openclaw` no longer fails when OpenClaw adds one of its own log lines, such as a slow database statement, to its report that no older Omnesis plugin is installed. When retiring the older plugin really fails, the error names that failure instead of the log line.
