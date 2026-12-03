---
"omnesis": patch
---

Long compressed recordings now decode and transcribe in bounded chunks instead of expanding the whole recording in memory. Local Whisper, transcription servers and audio chat models preserve the recording's complete duration and transcript timing. Cancellation stops and joins the decoder even while a model processes a chunk; the six-hour processing budget includes decoding, and a recording's decode timeout remains retryable without disabling transcription for later clips.
