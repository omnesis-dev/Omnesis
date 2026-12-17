---
"omnesis": patch
---

Images are read again when the `ocr` role is assigned to an HTTP backend whose API path is not `/v1`, such as the Google preset (`/v1beta/openai`). The image reader called `/v1/chat/completions` on every HTTP backend, so such a backend answered 404 and the image was stored with no text. It now uses the backend's own API path, as every other role does, and picks up a change to a backend's address without a restart.
