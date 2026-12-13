---
"omnesis": patch
---

The approval hook receives every privacy approval an external agent asks for, including watch requests that need the owner's attention, with the reason in the review text, and an agent's task on a watch; device and agent-access approvals stay outside it. A few unreadable older revisions no longer make a stateless watch's firing estimate unknown when they could not push it over the automatic limit. The iOS and Android apps can confirm or remove an agent's task on an approved watch.

An approval's review text in the approval hook changes on upgrade, so a hook decision on an approval delivered before the upgrade and sent after it is refused with 409, and the hook receives a fresh event to decide instead. Removing an agent's task from the iOS or Android app now names the waiting task, so a task confirmed meanwhile is kept rather than removed.
