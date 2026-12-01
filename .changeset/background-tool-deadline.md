---
"omnesis": patch
---

The Brain no longer fails knowledge saves after a minute when the `background-agent` role is on Codex or Claude Code. Those backends cut every tool call off at one minute, a limit meant for chat; a knowledge save runs its retrieval checks before it writes and on a large corpus can take longer, so the save failed, its batch stayed unresolved and the run repeated the same work. Background turns on those backends now give a tool thirty minutes, in line with the HTTP and Anthropic backends, which never limited a tool.
