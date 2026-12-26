---
"omnesis": minor
"@omnesis/provider-beeper": minor
---

Chats via Beeper can now read from Beeper Server, the headless Beeper. Adding or reconnecting the source asks whether you use Beeper Desktop, which you approve in the app as before, or Beeper Server, whose address and token you paste. `omnesis sources add` also accepts a sign-in question's prefilled answer when it runs without a terminal.

The first sync also waits for older messages Beeper is still loading. Before, a chat's older days could be left out for good when Beeper had just been set up.
