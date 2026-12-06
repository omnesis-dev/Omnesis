---
"omnesis": patch
---

A watch's waits no longer stretch, or stop firing altogether, after an unrelated item dated in the future is indexed. The engine's clock moved to each event's own date and never moves back, so one calendar entry for next week, a scheduled send, or a health reading from a device with a wrong date took the clock there, and every wait armed afterwards had its deadline counted from that date instead of from the event that armed it. A reading dated decades out silenced those waits for good. The clock now follows an event to when it happened but never past when the gateway recorded it. An event still keeps its own date for the wait it arms, so a reminder set relative to an appointment is unchanged, and a replay gives the same result as the live run.
