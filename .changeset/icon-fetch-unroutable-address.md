---
"omnesis": patch
---

The gateway no longer shuts down when a source icon's host resolves to an address it cannot reach, such as an IPv6 address on a network without IPv6 routing. The icon download fails and the source is shown without its icon, as for any other failed download. The same applies to the client metadata documents and key sets that external agents' sign-in reads.
