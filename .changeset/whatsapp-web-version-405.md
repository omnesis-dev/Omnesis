---
"omnesis": patch
---

WhatsApp connects with the WhatsApp Web version web.whatsapp.com currently serves, falling back to the version Baileys publishes and then to the bundled one, and looks the version up again when WhatsApp refuses it as too old. Previously a collector restart could leave WhatsApp refusing every connection with a 405 until Baileys published a newer version. When the refusal persists, the source now says that WhatsApp rejected the client version, names it, and what to check.
