---
"@omnesis/provider-local-files": patch
"@omnesis/core": patch
"omnesis": patch
---

Files deleted from a Local Files folder now leave search within an hour or two, however many there are, instead of after a day or more. The source's page counts the files on their way out, and a file that comes back keeps its document. A folder that is completely empty, or whose disk may be disconnected, still waits at least a day. `omnesis status` and `omnesis doctor` no longer show a source's informational notes as warnings.
