---
"omnesis": patch
---

Local Files now notices a file saved again within the same filesystem timestamp tick as its last sync, such as an editor replacing the file or a quick second save on a filesystem with whole-second times. Such a change was previously skipped until the file was edited again.
