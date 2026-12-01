---
"omnesis": minor
---

Tinfoil is a new backend for confidential inference: its models run in attested hardware enclaves, and the gateway verifies the enclave (the processor's attestation report, and its code against the signed release of its public source) before sending anything, then encrypts every request to it, so the provider cannot read prompts, documents, images or audio. A failed verification sends nothing. The backend's row in Settings → Models → Backends shows the verified enclave with its proof and a download of the evidence, and `omnesis backend attestation <name>` prints it. Tinfoil can serve the agent, embedder, OCR, transcriber and decision roles.
