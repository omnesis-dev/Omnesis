# Setting a Watch reminder from evidence

An experimental `stateful.wait` takes exactly one of `duration` and `until`.
Use `duration` for “three hours after this message”. Use `until` for “one hour
before the cancellation deadline in this message”.

## Example

An upstream node emits an order ID and the confirmed cancellation deadline.
Only confirmed amendments should reach this arm. A proposal to move the date
should fail the upstream check until the required party accepts it.

```json
{
  "id": "reminder",
  "type": "stateful.wait",
  "inputs": {
    "confirmed_terms": { "role": "arm", "key": { "order": ".order_id" } },
    "cancelled": { "role": "cancel", "key": { "order": ".order_id" } }
  },
  "until": { "timestamp": ".due_at", "before": "1 hour" },
  "on_collision": "reset"
}
```

If `confirmed_terms` reports `{"order_id":"H17","due_at":"2028-01-11T00:00:00+06:00"}`,
the engine schedules H17 for 17:00 UTC on January 10. Another confirmation
for H17 replaces that timer along with its payload and evidence. A cancellation
for H17 at 17:00 UTC wins over the timer. Other orders keep their own schedules.
Once a timer has fired or been cancelled, a new arm starts a new lifecycle.
A cancellation does not create a permanent ban on that key.

## When a deadline counts as passed

A deadline says something did not happen, so the clock reaching it is not
enough: every source on the wait's inputs must be known to have been read past
it. A source that vouches must have vouched past the deadline, and a source that
can only look must have finished a read that began after it. Until then the
deadline is held, with no time limit, and `omnesis sources show` lists the watch
under the source it waits for. A cancel whose event time precedes the deadline
still cancels, whenever it arrives. A source whose devices never announced how
current they are is judged by the clock, and so is one that several devices read
in place of each other while a device that announces nothing may be the one
reading it. `packages/watch/src/runtime/silence.ts`
decides which sources a deadline depends on, and
`packages/gateway/src/source-frontiers/` whether they are current.

## Deadline rules

- Each ordinary arm must project the same named, non-null field on its output.
  A document judge can declare `{"due_at":"timestamp"}` in `output_schema` and
  project it with `{"due_at":"$judge.due_at"}` in `output_map`. Project the key
  too when orders need separate timers. A cancel needs only the matching key.
- Use an ISO instant with `Z` or an explicit UTC offset at the deadline. The
  engine works in milliseconds. A date alone, an absent value, a time without
  a zone or an invalid date quarantines the arm and preserves the current timer.
- Omit the offset to fire at the instant. A single `before` or `after` accepts
  a positive elapsed duration in seconds, minutes, hours, days or weeks with
  whole-millisecond precision. A day means 24 hours. Calendar business days
  are available only for relative waits.
- With `reset`, a strictly older arm cannot replace a newer live deadline.
  A cancellation predating that live revision is ignored too. Revision order
  uses event time, capped at observation time for future-dated arms. Equal
  revisions follow journal order. Use `ignore` to retain the original schedule
  or bounded `spawn` for independent reminders without a cancel input.
- If the computed reminder time has already passed on arrival, the default
  `"if_past": "skip"` expires that reminder. A valid reset still removes the
  superseded timer. Set `"if_past": "fire_now"` inside `until` to catch up at
  the journal's observation time or the runtime clock, whichever is later.
  This policy applies when arming. Timers already persisted before an outage
  follow the ordinary catch-up rules when evaluation resumes.
