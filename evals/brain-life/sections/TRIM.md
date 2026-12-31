# When can the reader stop?

An agent opens up to six original records in one lookup. Keeping every
result can bury the one decisive line and makes the model read the
others again on later steps. Trimming by rank alone can remove the
detail that changes the answer. Can a small program take out whole
records while preserving the evidence a reader needs?

## Procedure before measurement

Replay the ordinary explicit lookup with six reads in each fictional
library. Keep the actual search, related-record logic, text delivery and
citation checks. Score the text after lookup. Every result has already
been read locally. This tests the cost of sending evidence to the model,
not a reduction in local database work. Do not put the experiment on the
interactive path.

Learn a score per returned record from its rank, word overlap with the
question, distinctive words shared with other records and details only
one record mentions. Use no answer text, IDs, expected excerpts or topic
labels in this calculation. Give the intercept and features to the
existing [logistic fitter](fit.mts) with ridge 2. Supervision is whether
the record occurs in the required set. Learn on D, E and F only.
Preserve the first two documents. Compare retaining all remaining
results above a cutoff against keeping everything up to the last such
result. Keep ties and document order. A simple control keeps the top
two, three or four originals.

Calibrate the cutoff separately on G, H, I and Ink. For each topic,
including both members of a possible ambiguity, take the **lowest**
score on any required record the baseline read that the rule could
remove. Use one for a topic with no such record. With 40 topic groups
and a nominal risk of 5%, keep scores at or above the second-smallest
group minimum. This applies a split conformal construction at topic
level. The books have different authors and distributions, and their
topics are related. A nominal risk is a calibration choice here. It
cannot guarantee the same error rate in another person's library.

In Dune and Pool count losses of required records even on questions
the original search could not answer completely. Report original and
retained records and serialized bytes, full evidence, clean reads
(no extra documents), partial evidence, and the documents still seen
on questions without an answer. The visible response includes a notice
when shortened. Measure the time to choose documents separately from
the retrieval. Request a fresh test only with no lost required record,
at least 20% fewer serialized bytes, 95th percentile policy cost under
two milliseconds and at least one advantage over the best equally safe
fixed cutoff. Prefer the simpler prefix when both qualify. Require the
same criteria on both independent books pooled before testing answers.
Do not adapt the policy to the independent results.

[Conformal risk control](https://arxiv.org/abs/2208.02814) and
[ToolChain-CRC](https://arxiv.org/abs/2606.18467) motivate calibration
over whole groups and caution about drift. [TRACE-Memory](https://arxiv.org/abs/2608.08446)
motivates the distinction between retrieving something and admitting it
to the model. [Knowing When to Stop](https://arxiv.org/abs/2502.01025)
motivates comparing with prefix selection. [TurnCost](https://arxiv.org/abs/2610.15093)
motivates treating transport bytes separately from tokens, cache reuse
and cost. These comparisons use none of the authors' trained models.

```sh
node --import tsx evals/brain-life/sections/trim.mts develop
# Only if the development thresholds pass
node --import tsx evals/brain-life/sections/trim.mts independent
```

## Development results

The calibrated cutoff was 0.01955. The program retained every score
above or equal to it and the first two results. A low threshold means
it was cautious about removing records. Each arm used the same 120
requests, 100 answerable and 20 asking for an absent detail.

| Reader          | Records | Required retained | Complete | Partial | Clean | Records on missing questions |   Bytes |
| --------------- | ------: | ----------------: | -------: | ------: | ----: | ---------------------------: | ------: |
| Six             |     717 |               143 |       97 |       3 |     0 |                          120 | 695,091 |
| Two             |     240 |               130 |       84 |      16 |    30 |                           40 | 289,249 |
| Three           |     360 |               140 |       94 |       6 |     0 |                           60 | 394,721 |
| Four            |     480 |               141 |       95 |       5 |     0 |                           80 | 500,027 |
| Adaptive prefix |     605 |               142 |       96 |       4 |     0 |                          105 | 605,400 |
| Adaptive subset |     602 |               142 |       96 |       4 |     0 |                          104 | 603,069 |

On Dune the two adaptive methods both kept all 71 required records
found by the original lookup and covered the same 48 questions. On
Pool both dropped a required record for one two-part question. They
kept 71 of 72 records and covered 48 of 49 previously complete
questions. The six-record lookup supplied all the evidence on 43 of
46 multi-record questions. The adaptive methods did so for 42.

Over 1,200 warm selections the 95th percentile was 0.122 ms or less
for calculating both policies together. Retrieval took 1.34 seconds
in total for these 120 test cases, excluded from the policy cost.
Both adaptive policies missed the coverage target and saved about
13% of bytes, short of 20%. Even with two records, an absent detail
still cost two reads. We kept the independent books for another
method. The next question is how much repeated structure could be
removed while preserving every result.
