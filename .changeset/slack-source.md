---
"omnesis": patch
---

A Slack source indexes a Slack workspace with a user token: one document per channel or conversation per day, with its threads, edits and deletions reconciled over a bounded window, and read positions as analytics. Each source is named after its workspace and shows the Slack mark. An experimental session mode, offered only with `OMNESIS_EXPERIMENTAL=1`, reads a workspace the Slack desktop app on a Mac is signed in to.
