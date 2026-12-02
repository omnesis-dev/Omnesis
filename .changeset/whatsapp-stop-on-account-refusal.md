---
"omnesis": patch
---

WhatsApp stops connecting as soon as WhatsApp refuses the account or the link, instead of retrying it. A refused account (`403 forbidden`, which can mean it is banned or restricted) is treated like an unlinked device: the source says why, and no further login is attempted, across collector restarts and a re-enabled source, until the device is linked again with `omnesis sources reauth whatsapp:<account>`. A link that another connection took over (`440`) stops until the source is turned off and on again, so the two connections do not keep displacing each other. Every other close is still retried with a growing delay. The unlinked-device message now names the re-link command.
