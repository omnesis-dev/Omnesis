# One timestamp, several meanings

The same recorded time can appear on the search reference, in the source
metadata and on the document. A record can also describe an event at a
different time, arrive late or be corrected. The [earlier trimming
experiment](TRIM.md) saved space by taking some records out, including
one that the reader needed. Can we instead remove repetition _inside_
the result without losing the distinction between those clocks?

[HYVE](https://arxiv.org/abs/2604.05400) and
[JTON](https://arxiv.org/abs/2604.05865) motivate sharing repeated
structure across records. [Notation Matters](https://arxiv.org/abs/2605.29676)
motivates testing comprehension along with size. The experiment uses
ordinary JSON and this project's own format.

## Decision before running

An offline pass over 720 ordinary lookups found repeated identical
timestamps in all of them. The nine synthetic libraries deliberately
use the same creation and update times. This is a favorable case.
Across 4,231 returned records the model-facing text shrank from
3,854,424 to 3,084,786 bytes. Expanding the shared fields reproduced
every value including the local time labels and original text. No
additional record was necessary to get that saving.

For a separate manual reading check take 12 new episodes with six
originals each. Ask about one specific record, matching a short phrase.
Vary the time relationships three ways for each episode. Use local
calendar dates and minutes. A missing source edit or event time must
remain unknown even if the local update time or an old appointment
is visible. The model gets the actual serialized batch, no selector
indexes, expected answers, tools, earlier replies or correction calls.
The two renderings use the same records in the same order. Interleave
all 72 prompts deterministically and retain every assignment. Require
both the exact identifier and all three exact answers. Count an episode
only when all its variations pass.

Keep the compact representation only with at least 33 complete replies
out of 36, no fewer complete replies or episodes, no more wrong record
IDs or invented dates for missing fields, and at least 15% fewer bytes
on the 720 ordinary lookups. Require complete accounting and check that
all 36 pairs expand exactly. Report total model tokens separately
including the wrapper and cache. This small manual comparison can
identify an obvious regression, not prove equivalence in general.

## Checking the inputs against the gateway

Before any manual call, review found a missing field in the gateway
and an extra copy in the proposed fixtures. An original's source update
was stored but absent from the document the agent read. A local database
write cannot substitute for it. The read now carries a bounded
`sourceUpdatedAt` with a valid offset when available, separately from
`updatedAt`. [Bitemporal History](https://martinfowler.com/articles/bitemporal-history.html)
motivates keeping event and recording times separate. A source can
report the same time at creation and update. This does not establish
that anyone edited the contents. Providers can also use fallback times.
The test asks for the supplied timestamps, without attributing an edit.

Rebuilt the 36 pairs before first use. In both arms put the source time
on the document only, never in metadata. A scheduled event has both
`metadata.extra.start` and the corresponding numeric `ref.eventAt`. A
missing start has neither. A missing source update has no such field.
Keep the grading, thresholds and 12 episodes unchanged. Use six time
zones. In the two revised versions of each story, local indexing
happens 36 minutes after the last recorded source time.

Remeasured all nine development libraries, keeping the 720 queries and
4,231 delivered documents fixed. **Prior** leaves out the source update,
**repeated** includes it, and **shared** represents matching fields once.
The first row reproduces the original threshold calculation, so neither
column includes a source update there. Delayed removes the metadata copy
and dates the local write one day later. Edited also puts the source
update one hour after creation on every record.

| Input                             | Prior bytes | Repeated bytes | Shared bytes | Saving vs repeated | Saving vs prior |
| --------------------------------- | ----------: | -------------: | -----------: | -----------------: | --------------: |
| Original                          |   3,854,424 |      3,854,424 |    3,084,786 |             19.97% |          19.97% |
| Supplied, including source update |   3,854,424 |      4,145,112 |    3,104,226 |             25.11% |          19.46% |
| Delayed                           |   3,563,733 |      3,854,421 |    3,328,485 |             13.65% |           6.60% |
| Edited                            |   3,563,733 |      3,854,421 |    3,599,733 |              6.61% |          −1.01% |

A negative saving means adding the new information cost space overall.
These measurements cover only the response shown to the model, including
the rule needed to reconstruct each row. They exclude wrappers, the
conversation, and the answer. The rule appears before the list of
records. An error row, a missing reference time, a single result, no
time zone or no coverage marker keeps the old representation.

```sh
node --import tsx evals/brain-life/sections/trim.mts sizes
f=evals/brain-life/sections/clock.mts
# Use an empty private directory. The paid step needs an external quota guard.
node --import tsx "$f" dry clocks "$scratch"
node --import tsx "$f" --manual-gpt-6-luna clocks "$scratch" "$guard"
node --import tsx "$f" report clocks "$scratch"
```

## One page body during maintenance

The same question about repeated fields applies to wiki editing.
For each of 30 pages and three life overviews, publish the fictional
library with its verified links and read the stored node in both modes.
Check that stripping tags reproduces the stored text. Keep claim text,
references, parentage and verification details for editing. Omit just
the extra page-wide copy of the text. The owner view and the stored
node keep their usual representations.

| Page data                                                 |  Before |   After |
| --------------------------------------------------------- | ------: | ------: |
| Reading, bytes                                            | 168,893 | 140,335 |
| Editing, bytes                                            | 188,507 | 159,949 |
| Full editing offers with 4,096 characters left            |      12 |      16 |
| Full editing offers with 8,192 characters left            |      24 |      27 |
| Full editing offers with 16,384 or 65,536 characters left |      33 |      33 |

The two runs matched the one-copy and two-copy predictions for every
view. The offer simulation uses the production fitter with one first
item, a fixed fingerprint, the node version and every claim pending.
A real offer can include other instructions and different versions.
These are savings on page data. A larger offer can consume the freed
space, so this does not imply a corresponding drop in model spend.

```sh
node --import tsx evals/brain-life/sections/views.mts
```

## What survived the reading test

The manual `gpt-6-luna` comparison completed and metered all 72 requests.
All 36 pairs expanded to identical data. The shared-field rendering
failed the reading criteria and lives only in this benchmark.

| Measurement                               | Explicit timestamps | Shared fields |
| ----------------------------------------- | ------------------: | ------------: |
| Complete, all 36                          |                  35 |            29 |
| All versions of an episode correct, of 12 |                  11 |             5 |
| Equal source and local timestamps, of 12  |                  12 |             5 |
| Revised timestamp, of 12                  |                  11 |            12 |
| Missing timestamp, of 12                  |                  12 |            12 |
| Wrong record / invented missing date      |               0 / 0 |         0 / 0 |
| Result bytes                              |             199,851 |       173,649 |
| Uncached input                            |             261,454 |       260,570 |
| Cached input                              |             201,856 |       191,232 |
| Output                                    |               2,872 |         4,182 |
| Total tokens                              |             466,182 |       455,984 |

The explicit reader missed one creation minute. The shared reader
returned “unknown” for seven supplied source updates and five of
their creation times. Every such error was on a record where all
three timestamps agreed and only the reference time was shown.
The single legend was reversible by code but easy to overlook while
reading. Only 2.2% of tokens were saved once the wrapper and replies
were counted.

The gateway keeps source timestamps explicit. After moving the
renderer to this benchmark, all 72 assignment hashes, including
the exact instructions, bytes and keys, matched the original run.
The source contract changes when code moves. Use a fresh directory
to reproduce this comparison.

## Put the names beside the value

The missed timestamps all required using a legend located far from
the record. [Lost in the Middle](https://arxiv.org/abs/2307.03172)
motivates a check for this kind of separation. The new variant labels
the shared instant inside each record, for example
`sourceCreatedAt = sourceUpdatedAt = updatedAt = ref.ts`.
Dates that differ or are absent remain as before. A document must have
an exact source creation match. Leave an existing compound key alone.
Do not change content, order, calendar fields, IDs or the available
evidence. This is a local experiment on model-facing JSON.

Reuse the same twelve stories as development tasks. Compare with a
new explicit reader, interleaving the two arms over all 36 questions
in a new fixed order. Use every assignment including any failures.
Check exact expansion before running. Require at least 33/36 correct
and all versions right for at least 11/12 stories. Neither number may
decline against the explicit reader. Allow no wrong records or invented
missing timestamps, require a reduction of at least 15% from explicit
bytes in the original 720 lookups, and no growth in total model tokens.
Even a pass on these repeated examples would need confirmation on
independent material before use. Run the commands above using
`beside` as the bank in a separate private directory.

### Development result with labels next to the value

| 36 questions per reader             | Explicit | Same record |
| ----------------------------------- | -------: | ----------: |
| All fields correct                  |       33 |          36 |
| Stories correct in every version    |       11 |          12 |
| Wrong ID or supplied a missing time |        0 |           0 |
| Result bytes                        |  199,851 |     178,185 |
| Uncached input                      |  251,526 |     237,355 |
| Cached input                        |  211,712 |     215,424 |
| Output                              |    2,856 |       3,068 |
| Total tokens                        |  466,094 |     455,847 |

The three mistakes with explicit labels were local times off by an
hour on one story. This does not establish a general advantage over
explicit fields. All 72 assignments completed and were metered.
Over the separate 720 lookups the new view used 3,265,837 bytes
instead of 3,854,424 (15.3% less). With a supplied update timestamp
it saved 19.4%, with delayed local writes 10.7% and with distinct
edits 5.1%. Every machine expansion matched. This passed the first
check on repeated material.

### Independent confirmation plan

Use 24 new stories written separately from the selector and its
scoring logic. Each story has six related notes. Read each in three
conditions. Some notes are imported late, some include a distinct
source update, and others lack either an event or provider update.
In one version a source with a missing update has a local write at
exactly the creation time. The timestamp still has to be omitted.
Use a different mix of time zones and dates, including local clock
changes. Vary equal and distinct fields within each result. Give
each reader the same question, in a fixed interleaved order.

Use `transfer` as the bank in a fresh directory. Require 66/72
complete responses, 22/24 stories with all three correct, and no
decline on either measure. Require no invented time or wrong record.
Count interrupted calls as misses. Include cached input and output in
the token comparison, which must improve. Require exact restoration
for all queries and keep the 15% threshold on the original 720 lookups.
Changes to how the model sees a result must leave tool records,
citations and unannotated results intact. These are narrow timestamp
extraction checks, not general question answering.

### Confirmation result

| 72 questions per reader          | Explicit | Same record |
| -------------------------------- | -------: | ----------: |
| All fields correct               |       68 |          63 |
| Stories correct in every version |       20 |          17 |
| Wrong ID                         |        0 |           0 |
| Supplied a missing time          |        0 |           3 |
| Result bytes                     |  394,189 |     346,304 |
| Uncached input                   |  339,852 |     327,616 |
| Cached input                     |  583,040 |     571,904 |
| Output                           |    5,604 |       6,451 |
| Total tokens                     |  928,496 |     905,971 |

All 144 assignments completed with usage and matched the planned
input digests on replay. Both readers found the right records. On
three records with no provider update the compact reader treated a
shared creation and local write time as a provider update. That
failure matters more than the smaller prompt. **Keep explicit
timestamps.** Both compression variants stay in this evaluation.

Both readers also stumbled around clock changes and New Year.
For example, an instant written on December 31 can be January 1 in
the owner's time zone. At the tested revision the annotation gave
the local hour, day and month but left the year implicit. A model
could copy the year of the original instant. This is a separate
problem from keeping the fields distinct. These scores describe
the original local labels. Check out the revision of this experiment
to replay the old inputs after a change to the time formatter.
