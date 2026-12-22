---
"omnesis": patch
---

Confidential inference through Tinfoil now uses Tinfoil's current attestation format, which its routers require from 16 January 2027. The gateway verifies a fresh attestation document from the enclave for each verification, and the proof shown in the portal and by `omnesis backend attestation` lists the new checks. An older gateway stops reaching Tinfoil on that date: every request is refused because the enclave can no longer be verified.
