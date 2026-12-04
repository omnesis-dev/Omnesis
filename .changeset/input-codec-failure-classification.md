---
"omnesis": patch
---

Treat an unsupported input codec reported by older bundled FFmpeg builds as an unreadable recording, so it does not trigger a decoder recovery probe or count against transcription model health. Decoder startup and output encoder failures remain runtime failures; cancellation and decode timeouts retain their existing handling.
