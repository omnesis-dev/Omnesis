---
"@omnesis/agent-integration": patch
---

On Windows, when two Hermes or OpenClaw processes refresh their Omnesis sign-in at the same time, the one that waits now takes over once the other finishes. Before, the waiting one could fail: OpenClaw at once, and Hermes only after nearly four minutes of silence.
