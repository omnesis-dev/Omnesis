---
"omnesis": patch
---

The Claude Code backend no longer fails a turn when the model calls an Omnesis tool by its bare name: Claude Code refuses the call and the model retries with the offered name, up to three times a turn. Each tool result reaches the model within the CLI's output limits, at most 45,000 characters, instead of as a file reference the session cannot read: a large batch keeps its leading entries and names the ones to call again.
