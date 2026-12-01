---
"omnesis": patch
---

Watches (experimental) catch up on a backlog much faster. An event no node of a watch could react to now only moves that watch's cursor, and a run of such events shares one write; a watch is evaluated every second while events arrive, reading up to 1000 at a time. What a watch fires, and when, is unchanged.
