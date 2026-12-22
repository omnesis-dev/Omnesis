---
"omnesis": patch
---

The WhatsApp source now uses Baileys 7.2.4, which fixes [GHSA-gr39-hf76-ppfv](https://github.com/WhiskeySockets/Baileys/security/advisories/GHSA-gr39-hf76-ppfv): with the earlier version, anyone able to call the linked account could make WhatsApp chat identifiers resolve to a phone number of their choosing. The update does not clear a mapping forged before it was installed.
