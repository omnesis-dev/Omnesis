---
"omnesis": patch
---

A request whose client closed its side before the body was complete is answered with a retryable 408 `REQUEST_BODY_INCOMPLETE`, as a body that stops arriving already is, instead of a bare 400 a phone would count against its batch.
