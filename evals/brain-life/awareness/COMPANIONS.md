<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Could the brief have included the missing fact?

A pickup appears in Today. Knowing whether it overlaps a call requires the
call as well. Before spending money preparing such combinations overnight,
we asked how often even a perfect choice of entries could help. We set a
minimum of **four more questions** with all their knowable parts present,
at the existing three entries per horizon, while losing no protected facts.
The maximum was three, even before charging a single byte.

This is an offline test of the available information in Today and This
week. It generates no advice, issues no notifications, asks no model and
changes no production behavior.

## Reproduce

Run from the repository root with workspace dependencies installed.

```sh
node --import tsx evals/brain-life/awareness/companions.mts
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-awareness-companions.test.mjs
```

The program prints JSON containing totals by story and each set of
questions that shares an opening. Every experiment uses the [same fictional
histories and 40 passive questions](README.md#how-much-does-the-question-change-selection).
The test checks the accounting, the sharing of openings, missing evidence
and delivery constraints. A particular quality score is never a CI requirement.

## What the oracle can see

1. Replay the 34 instants in two histories with empty questions. In each
   case save the local database at that instant. Read every distinct
   opening with its original date, time zone, Tasks setting and source
   exclusions. Reconstruct its candidate list using the production calendar,
   task and wiki readers. Check that rendering the full list reproduces
   the original owner context exactly.
2. Only after freezing all 48 openings, load the passive requests and
   scoring key. They use 28 openings at 25 instants. Every question about
   the same opening has to share one selection. Two different exclusions
   can produce different openings at the same clock time. This is a
   development study with public keys. The oracle sees the future requests
   for scoring. Its choices cannot run in a real chat.
3. Credit a part only if all its required facts are present. Preserve each
   part the original brief could supply, even if the question as a whole
   lacked some evidence. Also preserve every displayed owner task and every
   displayed priority from the original [base](key.mts) and [crowded](pressure-key.mts)
   keys at those settings. Take the union across matching examples,
   including their question-specific priorities. This protects 91 entries
   across the 28 openings before counting additional answer parts.
4. Enumerate choices by fact identity. Two calendar copies of the same
   booking count once. Two tasks citing a common original count separately.
   Maximize fully covered questions, then covered parts, then minimize
   entries added or removed. Break remaining ties by enumeration order.
   In comparisons without a byte constraint, unrelated optional facts
   cannot improve coverage. For actual packets we try those too, since a
   highlight can remove a longer directory entry.
5. In the **slot ceiling**, allow every eligible fact in the independent
   fixture inventory, even those a real reader might have overlooked.
   Each costs one row in its correct horizon. Ignore all byte limits.
   In **packed** comparisons start with the reader's candidates and check
   their rendered wording, dates, statuses, references, timing relations
   and source eligibility. The life overview stays fixed. Rebuild the page
   directory for each new selection. Require no increase per opening in
   raw UTF-8 bytes, JSON-escaped UTF-8 bytes or UTF-16 length for the
   complete orientation, and no increase in UTF-16 length for the brief.
   This is a size comparison. Actual token costs depend on the tokenizer.

Seven questions have no known part and receive no credit for silence.
Five contain both known and unknown details. In the table, **covered**
counts every question with all its known parts present, **fully knowable**
restricts that measurement to requests with no unknown details, and
**multiple facts** restricts it to those requiring several distinct facts.
The last two groups can overlap. These are availability measures.
A correct answer and an appropriate abstention still need a reader.

## Results

| Selection                                            | Covered / 33 | Fully knowable / 28 | Multiple facts / 17 | Parts / 61 | UTF-8 bytes |
| ---------------------------------------------------- | -----------: | ------------------: | ------------------: | ---------: | ----------: |
| Original                                             |           20 |                  18 |                   9 |         40 |      38,314 |
| Three per horizon, packed                            |           22 |                  19 |                   9 |         42 |      38,199 |
| Three per horizon, slot ceiling                      |           23 |                  20 |                  10 |         44 |   Unbounded |
| Four per horizon, packed                             |           24 |                  20 |                  10 |         46 |      38,143 |
| Four per horizon, packed with appointment protection |           23 |                  19 |                  10 |         45 |      38,240 |
| Four per horizon, slot ceiling                       |           27 |                  23 |                  12 |         52 |   Unbounded |

We counted each opening once for bytes. The original candidate lists
contained every required fact ID. Of the 13 incomplete questions, eight
would need more than three rows in Today to fit alongside the protected
set. Two others would need more than three in This week. Those ten
do not fit even considered individually. One more question about two
clock labels fits by row count but fails the packed comparison. The two
remaining questions fit a different three-row selection.

As sensitivity checks, preserve the original answer parts but remove
all other protections. The three-row ceiling rises to 28 covered
questions. Protect displayed tasks, ongoing bookings and the next
displayed appointment instead of the native priority keys and it falls
to 21. These choices measure different priorities.

### A fourth entry

After measuring the three-row limit, we tried an extra slot in each
horizon. For a fourth entry, append the last newly selected fact in
candidate order using its complete separately rendered row. The
preceding rows keep their own timing hints. No new arithmetic label is
added for the fourth entry. Regenerate the directory, check the
assembled rows and apply the same length and byte limits. This tests one
layout offline. The gateway still has three slots per horizon.

All four gains came from the same crowded story. It rose from 7 to 11
covered questions out of 18 while the first story stayed at 13 out of 15.
Two gains (`p32`, `p40`) concern questions with unknowable details.
Only `p29` needs multiple facts. The gain on `p33` displaced a call
scheduled for that moment. Adding the appointment protections to all
previous priorities prevents that exchange. Every gain displaced the
same earlier statement about permitted playback. A question about
playback at those instants would make that choice costly.

## A smaller next experiment

Test one reversible encoding for related appointments. Share only an
identical date and status, retaining each complete time, offset, label and
source reference. Decode the packed form before scoring and require exact
identity for each row. Keep current and next appointments, and repeat
the paired trial with hidden questions about both a companion and the
fact that would be displaced. Use separate people, changed permissions,
cancellations and repeated local hours. Stop if the upper bound cannot
add four fully knowable questions without losing earlier parts. A
successful bound would still need a selector blind to future questions,
measurement with the actual tokenizer and an independent owner-chat trial.

[Joint evidence selection](https://arxiv.org/abs/2611.40954) motivates
scoring combinations. [Time and entity scope](https://arxiv.org/abs/2611.16492)
and [changing requirements](https://arxiv.org/abs/2612.20547) motivate
retaining distinct identities and replaying the correct historical state.
[ProSeek-Bench](https://arxiv.org/abs/2612.26541) distinguishes a need
from obtaining its evidence at the right time.
[Budgeted evidence evaluation](https://arxiv.org/abs/2612.09880) motivates
measuring what reaches the reader under equal limits. The oracle,
thresholds and proposed encoding are local experiments.
