---
"omnesis": patch
---

See exactly what approving an answer shares. Every place you can approve one now lists the sources released with it, with their titles, dates and links, and shows the answer's formatting instead of raw Markdown.

The approval hook's review text for an answer is now plain sentences with the question, the reason, the answer and its sources, rather than JSON. The hook also receives a signed `approval.settled` event, without any content, when an approval it was sent is decided elsewhere, expires or changes; a service that does not know the event can refuse it. Because the review text changed, a hook decision on an approval delivered before the upgrade and sent after it is refused with 409, and the hook receives a fresh event to decide instead.
