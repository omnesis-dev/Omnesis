---
"omnesis": patch
---

An experimental Beeper source, offered when the collector runs with `OMNESIS_EXPERIMENTAL=1`, indexes the chats of every network connected in Beeper (LinkedIn, Instagram, Messenger, WhatsApp and more) from the Beeper app's local API: one conversation per chat per day, labelled with its network as `network`, `bridgeType` and a tag, with Beeper labels as further tags and the people in each chat keyed by their Beeper user id, phone number and email, your own messages resolving to you. It signs in with OAuth in the browser asking for Beeper's `read` permission only (and saying so when Beeper grants more), issues nothing but read requests, and reports a closed Beeper as something to open rather than a sign-in to repeat, continuing where it stopped; a network that needs reconnecting inside Beeper is reported on the source while the others keep syncing. A chat that disappears from Beeper never removes what is indexed.
