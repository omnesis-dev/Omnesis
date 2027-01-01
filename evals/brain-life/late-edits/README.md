# A correction that arrived before the page

A message can be recent in the person's life and old in the index. What happens if
the Brain already set it aside when it first writes about the underlying subject?

```sh
node --import tsx evals/brain-life/late-edits/trial.mts
node --import tsx evals/brain-life/late-edits/trial.mts --transfer
node --import tsx evals/brain-life/late-edits/trial.mts --changes
```

Each story has an earlier record, a claim and two possible newer messages, one
at a time. The subject and dates are identical in both versions. In one the
claim needs review. In the other the original still holds. Two independent
readers classified each shuffled alternative without the answer key, agreeing
with the authors on all 152. They are model readers, not a human panel.

The runner uses a fresh migrated database for each world, the normal document
and page writers, and a scripted positive verification of the earlier claim.
It checks that the claim is available for answers. It then uses the gateway's
actual cue publication, admission, matching, target writer and qualified
support reader. There is no inference. A correct detection means the original
claim has stopped being available for answers pending review. Only a later
editorial decision can establish what really changed.

- **Before** forces the newer message through a low-worth decision _before_
  page publication. Both discovery and review opportunities can otherwise
  look identical in a transcript of the final page. Only a new deadline makes
  the record eligible again. It must then pass ordinary matching. Repeat with
  24 other screened messages and reverse their arrival order.
- **After** sends the newer message through normal matching with the page
  already present. Both versions are considered by design. Here the useful
  comparison is whether the check withholds a claim in error.
- `admitted` and `unnecessary` count considered changes and controls.
  `withheld` and `lost` count withdrawals on changes and controls.
  `paired` requires the right treatment of **both** versions of the same
  story. `p50ReaderMs` and `p95ReaderMs` report wall time for cue preparation, sensitive to load.

## Results

The first set has 36 stories in six languages. We developed the comparison
there. The second set has 40 new stories in eight languages. We froze the
comparison before opening its scores. The required early detections were
10 and 12 respectively, with no unnecessary early reviews or missed existing
matches after publication. We compared against the previous reader on the
same cases and fixtures.

| Arrival and set     | Changes caught, earlier reader | Changes caught, new reader | Unchanged cases withheld, earlier → new | Correct pairs, earlier → new |
| ------------------- | -----------------------------: | -------------------------: | --------------------------------------: | ---------------------------: |
| Before, development |                           0/36 |                      13/36 |                                   0 → 0 |                       0 → 13 |
| Before, transfer    |                           0/40 |                      15/40 |                                   0 → 0 |                       0 → 15 |
| After, development  |                          10/36 |                      14/36 |                                   0 → 0 |                      10 → 14 |
| After, transfer     |                          15/40 |                      16/40 |                                   4 → 4 |                      11 → 12 |

Each early admission led to the expected withdrawal. Both arrival orders of
the extra 24 records gave the same decisions. All 25 previously detected
ordinary changes remained detected. The four unnecessary reviews were the
same four cases. A confirmation can still resemble a transition. Most missed
changes use fuller prose or do not present a field the reader can compare.
The experiment does not estimate how frequently this happens in real use.
The gateway journey in `brain-wiki-reassessment.e2e.test.ts` also drives the
screening decision and the subsequent scripted edit through the live engine.

## Are the units the same?

A third set contains 48 pairs in six languages, half about measures, half
about relationships. Two readers classified the shuffled bodies without a
key. Both agreed with the authors on all 96. The earlier 76 stories now
serve as development data. We froze the new comparator before opening
scores for these 48. We required at least five extra correct early pairs on
each set, an improvement after publication, no lost detections or new
withdrawals on unchanged claims in either order, no unnecessary early work,
and less than three times the earlier median cue preparation time in both
orders with 24 other records.

| Arrival and set     | Changes caught | Unchanged claims withheld | Correct pairs |
| ------------------- | -------------: | ------------------------: | ------------: |
| Before, previous 76 |        28 → 35 |                     0 → 0 |       28 → 35 |
| Before, new 48      |         9 → 16 |                     0 → 0 |        9 → 16 |
| After, previous 76  |        30 → 37 |                     4 → 4 |       26 → 33 |
| After, new 48       |        17 → 22 |                   12 → 12 |        5 → 10 |

A symbol-only attempt found two earlier corrections but missed six
previous hits. Restoring the surrounding sentence still lost one. We kept
the version that recognizes common full unit names too. Interpreting words
such as “per” as a denominator on all prices lost two early matches and one
ordinary match, so only explicit currency ratios get this special treatment.
The reader compares values without converting them. The result on the
new 48 stayed identical after fixing separated minus signs, rate boundaries
and other cases found in review. These checks are regression runs on data
already scored. No individual outcome changed between the two extra-record
orders. Their median cue times were 1.39–1.40 ms before the change and
1.32–1.33 ms after on the new set. These are local warm readings, sensitive
to other work on the host. They exclude model review, writer queue time
and the rest of the gateway.

The 12 mistaken withdrawals after publication are a substantial limitation.
A value comparison helps only when there is a well-defined field to compare.
Recognizing an update and determining its consequences are separate problems.

## Would a reader catch a change the literal comparison missed?

The fourth set has 64 more pairs in eight languages. They change things
like who is responsible, whether a proposal took effect or which cases an
agreement covers. Four independent model readers worked in two panels.
Each reader saw one version of each story in a shuffled order. Each panel
covered both versions. All 128 labels agreed with the authors in both
panels. No answer key, stable story identifier or alternative appeared in
the model input.

```sh
node --import tsx evals/brain-life/late-edits/trial.mts --prose
```

For the early case the literal reader caught zero of 64 changes and
withheld no controls. After publication, ordinary matching withheld two
changes and three controls. Neither arrival yielded a fully correct pair.
We compared two ways of asking a model once the relevant originals are
already known.

- **Direct** asks whether to review, keep the previous statement or remain
  uncertain.
- **Spans** asks the model to imagine giving the old answer today, check
  whether it still applies and copy a decisive excerpt from each record.
  A verdict with a missing or inexact excerpt receives no credit. We check
  that each excerpt occurs verbatim and includes a letter or number. This
  cannot establish that the quotation proves the conclusion.

Each fresh, tool-free Luna session receives four unrelated record pairs.
Successive groups switch which arm goes first. Both arms use the same
order within each group. All 112 reserved calls completed. A correct pair
requires an explicit correct verdict in **both** futures. Inconclusive,
invalid or missing responses never count. The agreement row uses both
calls and only credits a valid shared verdict.

| Set and reader        | Changes detected | Controls kept | Mistaken reviews | Unusable quotes | Fully correct pairs |
| --------------------- | ---------------: | ------------: | ---------------: | --------------: | ------------------: |
| 48 earlier, direct    |               48 |            47 |                0 |               — |                  47 |
| 48 earlier, spans     |               36 |            40 |                0 |              18 |                  29 |
| 48 earlier, agreement |               36 |            40 |                0 |              18 |                  29 |
| 64 new, direct        |               64 |            62 |                2 |               — |                  62 |
| 64 new, spans         |               43 |            37 |                1 |              46 |                  24 |
| 64 new, agreement     |               43 |            36 |                1 |              46 |                  23 |

A secondary diagnostic scores the judgment before rejecting bad quotations.
The spans arm then gets 45 and 61 pairs right respectively. Copying errors
explain much of the gap. Asking for quotations changes the prompt and the
response format at the same time. These figures cannot isolate either
effect. Across both sets the direct reader consumed 353,670 uncached input,
276,224 cached input and 2,715 output tokens. The spans reader used
422,302 uncached input, 218,624 cached input and 11,690 output tokens.
Each figure includes CLI overhead.

We required at least 70% fully correct pairs on the earlier set, 80% on
the new one and **no mistaken reviews** to consider automatic review.
Neither reader passed. Direct cleared our advisory bar of 70% fully
correct pairs and 95% precision on both sets. The comparison therefore
remains a suggestion to an existing reader. No extra classifier runs in
the gateway.

### Does the reader actually get the opportunity?

A single opt-in Brain run can suggest both records while inspecting the
earlier original. The trigger uses the shared title subject and reference,
the order of the underlying events and the recent screening decisions.
Only the regular read and save tools can establish a fact. The test adds
24 unrelated records in both orders. A suggestion must name the correct
versions of both originals, leave the other records untouched and change
no admission deadline.

| Set        | Suggested changes | Suggested controls | Additional changes beyond the literal route | Correct pairs using recorded direct judgments | Mistaken suggested reviews |
| ---------- | ----------------: | -----------------: | ------------------------------------------: | --------------------------------------------: | -------------------------: |
| 48 earlier |                31 |                 31 |                                          31 |                                            31 |                          0 |
| 64 new     |                59 |                 59 |                                          59 |                                            57 |                          2 |

The result includes the cost of proposing just as many control reads as
change reads. Both orders gave the same opportunities as the empty desk.
Median selection time with 24 other records was 1.40 and 1.46 ms,
respectively. The 95th percentiles were 1.73 and 2.15 ms. These times
exclude queueing and inference. Combining the literal route with these
recorded judgments yields 47 and 59 **potential** detections. This is an
offline estimate conditional on a paid reading of the parent. A suggestion
may not fit, a reader may not follow it and a save may fail verification.
It is not an observed reduction in stale wiki pages. The separate
`brain-wiki-reassessment.e2e.test.ts` journey requires a scripted editor
to follow the offered pointer, batch-read both originals and publish the
qualified statement in the first revision, with no extra review target.

### Manual model comparison

Run each bank in a separate new, private directory. The guard must be an
absolute executable path and return success only while a call is permitted.
Review the dry plan before incurring model cost. Keep all receipts private.
Reporting verifies the original reservations and adds the opportunity
calculation without model access.

```sh
bank=prose # also repeat with changes
out=$(mktemp -d)
script=evals/brain-life/late-edits/read.mts
node --import tsx "$script" dry "$bank" "$out"
node --import tsx "$script" --manual-gpt-6-luna "$bank" "$out" "$guard"
node --import tsx "$script" report "$bank" "$out"
```

[Work on checking exact spans](https://arxiv.org/abs/2607.00895)
motivated testing the copies separately. [SURE-RAG](https://arxiv.org/abs/2605.03534)
motivated an explicit uncertain outcome. [Budgeted context restoration](https://arxiv.org/abs/2607.16848)
motivated charging for the controls and counting input, cache and output separately.

## Design references

[MEME](https://arxiv.org/abs/2605.12477) separates finding a fact from
updating its consequences. [LatticeMind](https://arxiv.org/abs/2608.08236)
motivates using cheap comparisons before asking for semantic reconciliation.
[Work on memory descendants](https://arxiv.org/abs/2611.35443) motivates
tracking unnecessary withdrawals alongside missed corrections.
The [Kontrast study](https://arxiv.org/abs/2607.25959) motivates checking
comparable fields. We use literal values in short text here. These results
and the thresholds above belong to this experiment.
