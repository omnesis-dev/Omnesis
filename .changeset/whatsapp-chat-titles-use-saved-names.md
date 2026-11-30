---
"omnesis": patch
---

WhatsApp conversations are titled with the contact's name instead of a phone number with hidden digits such as `+1∙∙∙∙∙∙∙∙42`. WhatsApp sends that hidden form for people whose number it keeps private, and a name saved under one of the person's two WhatsApp identities was missed when the chat used the other. A name that arrives after a conversation was indexed now updates its titles in place. A resync of the WhatsApp source retitles conversations indexed before this update.
