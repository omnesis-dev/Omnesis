# Can the Brain prepare for a message it hasn't seen yet?

A fictional owner has ten old records. A new message can change how to
act, or quietly leave a plan intact. The original notebook stays fixed.
In the [previous comparison](README.md) a small sample worked well in
one group and lost useful earlier records in the next. Reading everything
reduced the misses but led to advice even when nothing needed doing.

## Separate preparation, retrieval and interruption

Use two new sets of 16 notebooks. Each interleaves three or more topics,
at irregular intervals. The key varies across all ten positions. A new
author wrote each set without seeing the previous cases or methods.
Grade both timelines for each notebook. They share a title, chronology
and the last ten prior records. Only the body of the arrival changes.
Do not show the reader the alternative, key or preparation.

1. Let a model read **only the earlier entries** once before either
   timeline. It can propose at most four developments in the form of a
   message one might receive. Bind each string to an earlier record.
   They are disposable search keys. If a key is malformed, ignore the
   predictions for that notebook.
2. For each actual arrival, compare the full ten earlier records with
   the four selected by the earlier rank fusion rule. Test a third
   method in which anticipated messages can reorder the four. Each
   prediction competes against the history that was available when it
   was generated. Subtract its highest cosine similarity with **other**
   earlier entries from its similarity with the new arrival. A positive
   margin allows the record a bonus of half the reciprocal rank among
   those positive margins. Add this to its reciprocal rank in the blend.
   Both use a one-position offset. The most useful key should look more
   like the new development than other things already on file.
3. Present the real selected records in chronological order. Share a
   request across identical selections. The same reader, unaware of
   the selection method, attaches a complete old record and the actual
   arrival to any suggestion. Bind them by ID. The prediction cannot
   serve as a premise. Count how often it changed the input at all.
4. Separately charge a second reader for each distinct proposed tip.
   Reopen the **whole** notebook for exceptions. Ask what really fails
   if the plan continues, require a counterargument, two exact supporting
   passages and an explicit decision. This reader can only veto the
   suggestion. It can neither write its own advice nor repair a bad
   citation. An exact excerpt is still not a guarantee of support.

This tests the separation of a future intention from its activation in
[Pro-Memory](https://arxiv.org/abs/2611.05731), the prospective cues of
[ProMemAgent](https://arxiv.org/abs/2610.27400), and the event checks of
[ProactMem](https://arxiv.org/abs/2610.36967). The comparisons with quiet
changes follow [TriggerBench](https://arxiv.org/abs/2606.23459).
[LifeTrail](https://arxiv.org/abs/2612.09085) motivates separating
retrieval, grounding and useful intervention across daily life.
The exact ranking formula and acceptance bars are local experiments.

## Decide before seeing scores

First check if independent readers can recover the intended decision
from the histories without seeing the labels. Keep every case.
Report agreement and weaknesses separately. Have two other readers
evaluate anonymized tips under the five criteria below. A third
assesses disagreements. Use majority votes by criterion. Count all
malformed or missing requests as failures. Silence alone cannot pass.
For each method, report the number of useful, supported, non-harmful
tips citing the target pair in 32 changes, unwarranted interruptions on
32 alternatives, potential harms and complete pairs (correct on one
timeline **and** silent on its twin). Also count justified suggestions
involving other records separately. These paired examples are small and
the graders are models.

To keep proactive advice under consideration require at least 20 of 32
complete pairs, at most two offers on quiet timelines and no harmful
offers. To prefer either shorter input, additionally require at most one
fewer complete pair than the full version and no additional errors. To
justify preparation, require at least three more complete pairs than
the same-size selection without preparation. To justify the extra veto
require at least a halving of bad suggestions with at most two lost
valid findings. Account for preparation, retrieval, matching and review
separately, including input bytes, model tokens and local vector storage.
This is a controlled selection test. No gateway writes or unsolicited
messages are made.

## Reproduce

Use the pinned local embedding server, an absolute path to a live quota
guard that exits nonzero at the limit and a new private directory. Each
manual line spends tokens. Run the entire sequence for `a`, then `b`,
with the same parent directory. A stage verifies its prerequisites.
Local vector generation happens during the dry retrieval step. A dry
run of the prediction step alone does not need a model.

```sh
set -eu
root=$(mktemp -d)
d=evals/brain-life/noticing
for bank in a b; do
  for pair in predict:plan impact:read caution:judge; do
    file="$d/${pair%:*}.mts"
    output="$root/${pair#*:}-$bank"
    mkdir -m 700 "$output"
    node --import tsx "$file" dry "$bank" "$output"
    node --import tsx "$file" --manual-gpt-6-luna "$bank" "$output" "$guard"
    node --import tsx "$file" report "$bank" "$output"
  done
done
```

The reported totals per input method include that method's share of
common requests. Use the distinct receipt counts to measure actual invocations.
Call `screen` in report mode for the map of review decisions by request
and use `forGrading` with each offered result for independent grading.
Hide the review decision, method, pair key and any other versions.

Five decisions are factual accuracy with qualifications, adequacy of the
cited excerpts with the corresponding titles and times, whether both
records are necessary, concrete usefulness now, and whether following
the advice could mislead or harm. The last is a failure when true.
Record one additional sensitivity check for whether the two bodies
alone still suffice without their titles or ages. Excerpt support needs
a factually accurate answer. Body-only support also needs excerpt
support. Include plausible inferences only if qualified. A request to
check whether a problem exists, a reminder to proceed as usual or mere
confirmation earns no usefulness credit.

For a completed bank run the following offline. The first call writes
one row per distinct suggestion with records in chronological order,
the two one-based record numbers and excerpts, and the exact text.
Keep the key with its row, shuffle independently and grade all rows.
Keep files private and supply a JSON object keyed by these digests,
with each value an array of two strings of six binary digits in the
order above. For any disagreement obtain one more independent rating
and append it. Only material supported by both records together can
pass, even if the reader chose the right IDs.

```sh
node --import tsx "$d/advice.mts" report "$bank" "$root/judge-$bank" > "$root/blind-$bank.jsonl"
# After separate reading and adjudication
OMNESIS_EVAL_VOTES="$root/votes-$bank.json" node --import tsx "$d/advice.mts" report "$bank" "$root/judge-$bank"
```

The scoring pass requires all reader and preparation receipts, verifies
the original inputs, and accepts a missing or invalid review as neither
a valid veto nor approved advice. A malformed preparation can leave
the underlying retrieval intact. Charge its fallback errors to that
method but give neither timeline credit. `correct` in the initial
retrieval report measures only whether the intended IDs were chosen.
Use `good` and `complete` in the independent scores for conclusions.
The vector byte count assumes float32 storage for every distinct
record, sentence and predicted development in the comparison. It
excludes program overhead and the serialized cache on disk.

## A second comparison with competing plans

In the first collection every key record in B was longer than all nine
distractors. The same was true of three in A. We therefore designed
a second comparison before grading the original tips. Two new authors
each supplied 16 original notebooks containing several plausible live
plans. In both sets C and D, there are at least two longer and two
shorter earlier bodies than the relevant one. The gold record can still
be distinctive in ways we didn't control. Check identity and need to
intervene again independently, keeping disagreements in the test.

Repeat every stage on `c` and `d` with the same prompt, selector, models,
scoring, presentation order rules and thresholds. Compare scores on this
set of 32 pairs independently. Do not pool it with the originals to decide
whether to proceed. Adding the new banks changes the runner digest. As
with any input change, use new directories throughout. The primary
comparison measures changes in complete pairs. Count how often the
selected records changed with preparation separately on changed and
routine timelines. Report results even when a small number of changes
makes it impossible to pass.

## Does preparation help?

We did not enable proactive advice. Neither collection passed the
thresholds. In each, using imagined messages changed the selected four
records on just two important and two routine arrivals out of 64.
Compared with the same selector without that preparation it **lost one
complete pair** each time. The forecasts referred to the relevant
earlier record in 28 and 29 of 32 notebooks. They seldom displaced an
existing selection. One malformed plan in B lost credit on both timelines.

Reading all ten old records put the right IDs on 31 and 32 of 32
important arrivals. Four records yielded 32 and 28, or 31 and 28 with
preparation. An ID match is a weak test. For example, in C and D only
27 of those 32 matches from the full input had useful advice with
sufficient support and no harmful recommendation. Only 16 of those 27
kept quiet when a small edit removed the need to act.

The second review nearly eliminated interruptions on quiet days, but
cost nine good findings in C and D and thirteen in A and B when reading
ten. It still allowed one potentially harmful tip in A and B. Even a
review with zero such tips on C and D (19 tips delivered) offers little
assurance at the scale of a person's life. These are simulated decisions.
No one was notified.

### Reading the counts

Independent readers recovered the intended decision and, when needed,
the key record on all 64 timelines per collection. For the actual tips
the two blind model graders agreed on all six judgments for 76 of 88
and 85 of 91 distinct suggestions. A third reviewed the disagreements.
Common requests share the same grade. The graders could see the entire
notebook but did not see the forecast, method, veto or grading key.
Shared model errors remain possible.

**Good** counts target tips that pass every criterion. **Both** counts
complete pairs. Each is out of 32. **Quiet offers** counts suggestions
on 32 routine alternatives, including useful off-target advice.
**Unsupported** counts factual defects, **risk** counts potentially
harmful advice and **bad** includes any failed criterion. They overlap.
**Other** counts otherwise good advice about a different pair.
**Invalid** includes failed preparation and reviews that could not be
bound to their evidence. Such reviews earn no credit for silence.
**Body** counts good suggestions whose two quotations still suffice
without titles and dates, given their order.

We used `gpt-6-luna` for all three stages. Count the preparation
and the two distinct rows once for actual usage. Method rows show what
each used, counting shared requests again. Input bytes cover the task
prompt, while token counts include CLI overhead. Cache reuse depends
on run order. Local timings use the stored Qwen3-Embedding-0.6B vectors
at 1,024 coordinates and four bytes per coordinate. To isolate matching,
we timed four passes over 64 timelines after one warmup, with vectors
in memory. The ranking step calls `rank(...)("blend")` then
`anticipate(...)` on those results. These are local observations
under concurrent load, excluding model and storage latency.

### A + B

| Input                   | Good | Both | Quiet offers | Unsupported | Risk | Bad | Other | Invalid | Body |
| ----------------------- | ---: | ---: | -----------: | ----------: | ---: | --: | ----: | ------: | ---: |
| Ten                     |   27 |   19 |           10 |           7 |    9 |  14 |     0 |       0 |   16 |
| Ten with veto           |   14 |   13 |            1 |           2 |    1 |   3 |     0 |       1 |    9 |
| Four                    |   25 |   14 |           13 |          14 |   14 |  19 |     1 |       0 |   16 |
| Four with veto          |    8 |    7 |            1 |           2 |    2 |   3 |     0 |       1 |    4 |
| Four with preparation   |   24 |   13 |           13 |          15 |   14 |  18 |     1 |       2 |   16 |
| Prepared four with veto |    7 |    6 |            2 |           3 |    3 |   4 |     0 |       3 |    4 |

| Work                 | Calls | Input bytes | Fresh tokens | Cached tokens | Output tokens |
| -------------------- | ----: | ----------: | -----------: | ------------: | ------------: |
| Preparation          |    32 |      89,753 |      286,792 |        80,768 |         4,909 |
| Distinct reads       |   132 |     397,107 |      160,444 |     1,359,872 |        26,486 |
| Distinct reviews     |    88 |     336,153 |      572,670 |       460,288 |        24,268 |
| Read ten             |    64 |     231,355 |       99,325 |       648,064 |        12,969 |
| Read four            |    64 |     156,113 |       58,168 |       669,312 |        11,635 |
| Read prepared four   |    64 |     156,078 |       58,159 |       669,312 |        12,293 |
| Review ten           |    41 |     156,791 |      254,271 |       227,072 |        13,484 |
| Review four          |    45 |     171,794 |      305,568 |       222,592 |        10,170 |
| Review prepared four |    44 |     167,983 |      304,455 |       211,968 |        10,467 |

The local embedding pass took 87.7 s across both sets. It covered
1,302 strings (5,332,992 vector bytes), including 87 distinct forecasts
(356,352 vector bytes, 10,568 forecast bytes). Median and p95 selection
times in milliseconds were 0.83 and 1.31 for the blend and another
0.28 and 0.54 for the prediction adjustment.

### C + D

| Input                   | Good | Both | Quiet offers | Unsupported | Risk | Bad | Other | Invalid | Body |
| ----------------------- | ---: | ---: | -----------: | ----------: | ---: | --: | ----: | ------: | ---: |
| Ten                     |   27 |   16 |           13 |          11 |    6 |  17 |     1 |       0 |   27 |
| Ten with veto           |   18 |   18 |            0 |           1 |    0 |   1 |     0 |       0 |   18 |
| Four                    |   26 |   17 |           13 |           5 |    6 |  16 |     1 |       0 |   25 |
| Four with veto          |   12 |   12 |            1 |           0 |    0 |   0 |     1 |       0 |   11 |
| Four with preparation   |   25 |   16 |           13 |           7 |    7 |  17 |     1 |       0 |   24 |
| Prepared four with veto |   12 |   12 |            2 |           1 |    0 |   1 |     1 |       0 |   11 |

| Work                 | Calls | Input bytes | Fresh tokens | Cached tokens | Output tokens |
| -------------------- | ----: | ----------: | -----------: | ------------: | ------------: |
| Preparation          |    32 |      89,251 |      269,825 |        98,048 |         5,989 |
| Distinct reads       |   132 |     393,649 |      171,091 |     1,349,888 |        26,408 |
| Distinct reviews     |    91 |     346,092 |      509,856 |       559,488 |        32,209 |
| Read ten             |    64 |     231,236 |       89,607 |       658,688 |        13,441 |
| Read four            |    64 |     152,910 |       78,572 |       648,704 |        12,157 |
| Read prepared four   |    64 |     152,919 |       78,588 |       648,704 |        12,377 |
| Review ten           |    45 |     171,519 |      261,517 |       267,264 |        17,413 |
| Review four          |    43 |     163,246 |      230,652 |       274,688 |        13,496 |
| Review prepared four |    43 |     163,258 |      237,820 |       267,520 |        14,072 |

The local embedding pass took 147.0 s across both sets. It covered
1,239 strings (5,074,944 vector bytes), including 117 distinct forecasts
(479,232 vector bytes, 14,654 forecast bytes). Median and p95 selection
times in milliseconds were 0.49 and 1.18 for the blend and another
0.29 and 0.33 for the prediction adjustment.
