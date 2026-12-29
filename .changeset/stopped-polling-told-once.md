---
"@omnesis/gateway": patch
"@omnesis/desktop-ui": patch
"omnesis": patch
---

When an app that checks for its watches' firings stops checking, Omnesis notifies you once, naming the connection, instead of saying "A watch fired with nowhere to go" at every firing. It stays quiet until the app checks again.
