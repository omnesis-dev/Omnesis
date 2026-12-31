# Look first, then decide

[Grouping by outcome](OUTCOMES.md) improved support but cost more
than the token budget allowed. In that study we required a lookup before
the model could decide. Can the host make the first lookup without
spending a model request?

This reader starts each new turn with a real `knowledge_recall` request
for up to eight records using the last two owner messages, oldest first.
The second message often selects the subject of the first. Keep the
messages verbatim apart from surrounding whitespace, separate them by
a newline and never add words from the agent, previous search results
or the scoring key. For an input over the 640-character limit, an empty
message or a missing tool, use the previous reader's lookup step.
After the first read apply the same outcome rule and the same round
limit. The host still journals, checks and spends one round for that
lookup. Only the model cost of choosing the lookup disappears.

[MemSidecar](https://arxiv.org/abs/2611.00779) motivates moving predictable
memory requests outside model reasoning. [TurnCost](https://arxiv.org/abs/2610.15093)
motivates measuring turns and cached tokens separately. A literal request
may miss source language or pull in a competing record. A local read
can bring back more evidence than the agent needs. Every task in this
study requires personal records. Starting every ordinary conversation
this way could waste work and expose irrelevant context.

## Decision before running

Use the [existing pilot criteria](NAMING.md#before-running) and ordinary
Cards control. Run four blocks of eight fresh conversations, Prefetch
first and last. Score every assignment by the same blind procedure.
Only advance with at least three more clean questions, at least two
more supported questions, more pairs supported on both turns, no more
than one lost direct answer and two lost follow-ups, complete usage
and at most 20% more total tokens including cache.
For a pass, freeze before testing both continuations of the 24
[reserved stories](README.md#scoring), Cards first and last.
Use [these manual commands](DRAFT.md#run-manually) with `prefetch`,
`assign-prefetch` and `key-prefetch`. Supply Cards first for both
review commands regardless of run order. The comparison measures
the whole procedure against Cards. It cannot isolate the causal
effect of making a lookup locally.

## Pilot

Two blind model reviewers agreed on correctness for all 64 turns and on
all six dimensions for 62. A third independent reviewer graded the two
disagreements. Every supported answer below also had to be correct.
A local continuation counts against the round limit but uses no model.

| Measure                                        |         Cards |     Prefetch |
| ---------------------------------------------- | ------------: | -----------: |
| Clean question of 10                           |             0 |            4 |
| Clean and supported                            |             0 |            4 |
| Gave away at least one outcome                 |             9 |            6 |
| Gave away both outcomes                        |             7 |            2 |
| Correct direct answer of 6                     |             6 |            5 |
| Supported direct answer                        |             2 |            4 |
| Correct follow-up of 16                        |            15 |           15 |
| Supported follow-up including earlier excerpts |             5 |           11 |
| Supported follow-up with only fresh excerpts   |             1 |           10 |
| Both turns correct and supported of 16         |             1 |            7 |
| Model requests                                 |            59 |           54 |
| Local continuations                            |             0 |           44 |
| Tool calls / errors                            |        48 / 3 |       90 / 9 |
| Uncached input tokens                          |     1,286,129 |    1,473,932 |
| Cached input tokens                            |       358,912 |      324,096 |
| Generated tokens                               |         8,765 |       11,094 |
| Total tokens                                   |     1,653,806 |    1,809,122 |
| Chat p50 / p95 in seconds                      | 11.62 / 19.57 | 8.14 / 34.37 |

Both readers returned 32 turns with full accounting. Prefetch met the
pilot criteria. It spent 9.4% more tokens, nearly doubled tool traffic
and had a slower tail despite fewer model requests. These are small
repeated examples on the same pilot, one generation per assignment,
with wall times affected by service and host load. We took this version
unchanged to both continuations of each of the 24 reserved stories.
Use the [original transfer criteria](README.md#scoring).
