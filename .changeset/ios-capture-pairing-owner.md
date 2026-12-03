---
"omnesis": patch
---

Keep offline iOS notes and Watch recordings bound to their original pairing, including across restarts and token rotation. Phone drafts capture their owner before typing or microphone permission waits, so changing pairings before pressing Done cannot retarget a recording or its transcription. Hold captures whose pairing is unknown or different, expose local recovery, and prevent an interrupted upload from deleting retained audio after a pairing change.

Automatic Watch capture delivery requires both the iPhone and Watch apps to support capture ownership. A new Watch app holds captures locally when paired with an older phone app and displays update guidance. An updated phone retains captures from older Watch builds, and any captures without a recorded owner, in Unsent notes for text copying or audio export. Same-pairing captures retain their owner through phone upgrades and token refreshes; unknown captures are never assigned to the current gateway.

Keep the sole audio of a phone voice note when a gateway cannot accept it: retry temporary outages, wait for an older or disabled voice capability, and retain oversized recordings for explicit export from Unsent notes. A refused voice upload never silently drops the only recording in these cases.

An upgraded Watch releases its local copy only after a positive versioned acknowledgement of durable iPhone app custody. Transport completion, failed saves, in-flight duplicates, and delayed legacy replies retain the copy for retry. Legacy unowned text is delivered to a capable phone for local recovery even when its first upgraded flush occurs after ordinary expiry.

Historical completion markers never count as new custody receipts. Keep expired Watch audio and interrupted or previously seen questions in manual-only local recovery, without re-asking or automatically turning them into notes.

Bind live and queued Watch text questions to their original pairing too. Keep a durable manual recovery copy before starting a pinned gateway runner. Older unowned, already-seen, expired, or differently paired questions never execute automatically; opening a recovery copy never turns it into a note. An older phone cannot receive the upgraded Watch's owner-protected question until it updates.

Use a separate protected transport envelope for owner-aware Watch captures. A phone rollback or transfer cannot turn a cached capability flag into permission for an older phone to forward private captures; old receivers cannot dispatch the protected payload, and no old acknowledgement releases the Watch copy.
