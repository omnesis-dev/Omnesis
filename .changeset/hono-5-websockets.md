---
"omnesis": patch
---

The gateway and relay run on Hono 5 and its current Node server, with their security fixes. A request to the gateway whose JSON `Content-Type` lists more than one type is refused with 400, and an HTTP upgrade to anything but WebSocket is answered 400 instead of being left open.
