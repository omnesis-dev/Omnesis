# Tracking current commitments

“Tell me when two different people are committed to covering this shift.”

A `stateful.collection` keeps one current contribution per member. Put the
shift on the input key, the person's stable identifier in `member`, and the
latest decision in `active`. If a judge extracts commitments, make both
acceptances and withdrawals positive matches. A withdrawal carries
`committed: false`. A judge that declines it leaves the old acceptance in place.

```json
{
  "id": "coverage",
  "type": "stateful.collection",
  "inputs": {
    "reply": { "role": "arm", "key": { "shift": ".shift" } },
    "close": { "role": "cancel", "key": { "shift": ".shift" } }
  },
  "member": ".person_id",
  "active": ".committed",
  "updated_at": ".sent_at",
  "fire_when": "count >= 2"
}
```

| Message       | Active members | Outcome |
| ------------- | -------------- | ------- |
| Ada accepts   | Ada            | Hold    |
| Ada repeats   | Ada            | Hold    |
| Ada withdraws | Nobody         | Hold    |
| Bo accepts    | Bo             | Hold    |
| Ada returns   | Ada, Bo        | Fire    |

## Choosing a key and updating a member

- Give the collection exactly one non-broadcast arm. Its input key selects a
  group. Without an explicit key the incoming key is inherited. A keyless
  source therefore gives a single group. For a multi-member count after
  a keyed step, specify the group explicitly. Use `"key": {}` to pool all
  members into one collection. A key containing the member ID would put
  each person in a separate group that can never reach two members.
- Use a nonempty string, ID or safe integer for the member. The number 7 and
  the string "7" name different members. An absent `active` field in the plan
  means every update contributes. With `active` configured, only a boolean
  is valid. An inactive member keeps its revision to fend off late messages.
- By default, updates follow event time. For a source with a separate revision
  clock, project a trustworthy `updated_at` instant with a UTC offset or Z.
  The later instant wins for a given member. At equal millisecond instants
  the higher journal sequence wins. A late correction changes the current
  state and cannot retract an earlier firing.
- A cancel clears the entire group, including its withdrawal history.
  A subsequent update starts a fresh group. Include a shift occurrence or
  season in the key if the label can be reused. The collection only sees
  updates sent by its upstream node. Ensure that the source actually emits
  each relevant change.

## Counts, totals and crossings

The native output `count` is the number of active members. Add
`"value": ".books"` to sum each member's latest pledge and expose `total`.
For example, `"fire_when": "count >= 2 AND total >= 10"` asks for at least two
donors and ten pledged books. A replacement of five books by three contributes
three. Withdrawals remove the contribution. Use comparable units and integer
minor units for money. Decimal text from numeric analytics columns is accepted,
with the same floating-point precision as a number.

The predicate starts false in each group and fires on a false-to-true change.
It rearms when the predicate becomes false. The watch policy `once_ever` stops
the whole watch after its first firing across all keys. For a recurring watch,
use `stays_active`. An optional `output_map` can expose the aggregates, the
group key, and the triggering update. Firings retain the contributing document
and item references. The state view shows the active count, optional total
and current predicate level.

## Bounds and recovery

Each group has at most 256 distinct members, including withdrawals, and 1,024
supporting evidence references. A node has at most 128 groups. For a larger
ledger, prefer SQL over the source's analytics table. The engine hashes the
member identifier and stores current values in its existing durable cell.
The update, cursor and any firing commit together.

A malformed input leaves the collection unchanged and records a quarantined
transition. An older revision is ignored. Exceeding capacity pauses the watch
with a budget failure before committing the event. Inspect the trace and
narrow the watch or rebuild it over an appropriate data source. Skipping the
event would leave the aggregate incomplete.
