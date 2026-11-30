---
"omnesis": patch
---

An experimental Kondo source, offered when the collector runs with `OMNESIS_EXPERIMENTAL=1`, indexes LinkedIn direct messages through Kondo's MCP server: one conversation per chat per day, archived chats included, Kondo labels as tags, and the people you message keyed by their LinkedIn member ids, with your own messages resolving to you. It signs in with OAuth in the browser, renews the grant in the background, calls only Kondo's read-only tools, and reports a closed Kondo tab as something to open rather than a sign-in to repeat, continuing where it stopped. Each document carries the chat's `threadKey`, the `inboxProfileId` it was read as, the other members' `participantProfileIds`, and the day's `direction`, `selfMessageCount`, `lastMessageFromSelf` and `lastSelfMessageAt`.
