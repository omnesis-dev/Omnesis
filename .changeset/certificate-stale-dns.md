---
"omnesis": patch
---

Connecting a gateway to the Omnesis relay no longer runs out of time when the computer's own DNS cache, as on Ubuntu and Debian, keeps saying a new record does not exist. A certificate that could not be issued is also tried again within minutes instead of after an hour.
