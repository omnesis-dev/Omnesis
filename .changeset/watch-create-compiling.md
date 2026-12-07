---
"omnesis": patch
---

Experimental watches: `create_watch` answers at once with the new watch's id and a `compiling` status, and its description says compiling can take minutes and how to follow it with `get_watch`. A retried create for the same request returns the watch already being compiled instead of a second one. Changing a watch while it still compiles says so, and a refused change names its real reason instead of a generic error.
