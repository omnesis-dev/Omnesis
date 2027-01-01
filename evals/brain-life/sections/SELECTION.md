# Can a small reader recognize when it has enough?

A search can find the right subject while missing the particular
combination of details in a question. A second record might supply the
missing detail or just mention the same subject again. Decide which
originals to open together, including the choice to open none.

The experiment uses anonymous [candidate exports](README.md) produced
before the existing text match. Compare with the automatic reader that
produced the export. The candidates already passed the normal eligibility
checks. They are an upper bound on what could survive delivery. No scores
or model predictions enter the facts of a wiki page.

## Before fitting

Use the ordinary view of six small libraries (D–I) and one book with
longer articles (Ink) for development. Keep every view of a subject
together. Reserve the longer books Dune and Pool for one evaluation
after choosing the method. These books already have published scores for
other readers. Any promising result needs independent confirmation with
new writers, different situations, busy calendars and a real gateway.

Use text from the question, subject, section, cited claim and original.
No answer keys, expected excerpts, document identifiers, author positions
or capture behavior as features. Treat a set as successful only when it
contains every required original. Score needless interruptions and
additional documents even if the result contains all the evidence.
Use both singletons and pairs. Cap serialized originals at the same
1,500 UTF-16 units. Keep byte counts separate. No new inference service,
model calls, embeddings or updates from personal data in this test.

Require at least 35/100 complete openings on Dune and Pool together,
at least 90% complete evidence among openings, at most two openings for
the twenty missing facts, zero unrelated records and under ten milliseconds
of added warm p95 selection time. Compare coverage at the same total byte
budget too. Quality thresholds are for deciding what to investigate
further. Procedural tests check the arithmetic and separation of data.

[Evidence sufficiency](https://arxiv.org/abs/2609.37469) motivates a
separate decision about whether the information is present. [Pair-ID](https://arxiv.org/abs/2608.08944)
motivates testing the effect of removing one member of a set.
[Joint selection](https://arxiv.org/abs/2611.40954) and
[budget-matched comparisons](https://arxiv.org/abs/2606.29959)
motivate comparing whole sets at a fixed cost. This is a local
experiment inspired by those questions.

## Frozen reader

For each eligible page enumerate the empty choice, every affordable
singleton and every affordable pair. A regularized conditional logistic
model gives each nonempty set a score relative to choosing nothing.
Features include agreement between original and claim, terms covered
by only one record, what the second adds over the better singleton
and the weakest covered part of a question. Tokenization and small
function-word lists are imperfect, especially across languages.

Fit on 600 ordinary requests. A training question that cannot be fully
answered from the candidates teaches the model to skip. Add harder
alternatives from the same training book and repeat the choice with a
needed record removed. No earlier presentation of the held-out article
or a question about it is eligible for fitting in that fold. A two-record
opening can succeed when either record suffices. Sum those probabilities
and the probability that both are required, then subtract 0.05 for the
extra original. Require a unique best choice and a value of at least
0.60. The empty choice supplies no content. The fitting penalty is 0.5.

The penalty, extra cost and threshold were chosen using the development
data. Leaving one article out at a time in Ink gave 12 complete sets
in 13 openings, including one needless opening. The original rule got
13 in 16 with two needless openings. Removing the cutoff found 28 in 35
but opened five missing details. Separate sufficiency prediction and
a training variant removing answer passages did not solve this problem
in development. The learned score is a ranking signal, not a calibrated
probability of truth.

Report the same frozen reader without its cutoff as a diagnostic. For
the equal-budget comparison, take the longest prefix of the descending
score order that fits the original reader's aggregate bytes. Keep ties
together. This uses future costs, so it is an offline comparison. Measure
selection alone over eligible requests, including feature extraction and
enumeration, for 20 passes after five warmups. Use all questions for
coverage, including those rejected by earlier gates.

After producing [the two exports](README.md), run the following with
no model or database. The first command fits a new model per held-out
article. The second performs one comparison on the reserved books.

```sh
node --import tsx evals/brain-life/sections/selection.mts develop "$study/pairs" "$study/books"
node --import tsx evals/brain-life/sections/selection.mts compare "$study/pairs" "$study/books"
```

## What transferred

| View | Method                | Complete | Opened | Missing details opened | Originals |  Bytes |
| ---- | --------------------- | -------: | -----: | ---------------------: | --------: | -----: |
| Dune | Original              |        6 |     11 |                      4 |        13 |  8,201 |
| Dune | Learned               |        7 |      8 |                      1 |        14 |  7,716 |
| Pool | Original              |       12 |     15 |                      3 |        18 | 11,930 |
| Pool | Learned               |        4 |      4 |                      0 |         8 |  4,474 |
| Both | Original              |       18 |     26 |                      7 |        31 | 20,131 |
| Both | Learned               |       11 |     12 |                      1 |        22 | 12,190 |
| Both | Offline, equal budget |       18 |     20 |                      2 |        36 | 20,057 |
| Both | Without cutoff        |       49 |     70 |                     14 |       119 | 68,046 |

Only 57 of the 100 answerable questions have an affordable complete
set in the export. Twenty further questions ask for something missing.
On these books, no method chose a document outside the subject, a
constraint already enforced at export. The fixed rule supplied complete
evidence in 11 of its 12 openings but fell far below 35 complete sets.
With the aggregate budget of the original rule, it matched the 18
complete sets, supplying 28 required originals instead of 24 at the
cost of opening five more originals overall. Eight of the 36 were unnecessary. Removing the cutoff
recovered many more complete sets while opening every missing detail
that reached the selection step. This would be a poor basis for treating
every retrieved original as sufficient to answer.

The shorter view repeated the ordinary totals. Under calendar pressure
the learned rule fell to three complete sets in three openings, compared
with eleven complete sets for the original rule. In the ordinary view,
1,420 timed selections on 71 eligible questions gave a warm median of
0.195 ms and a 95th percentile of 0.945 ms. These exclude database,
model, transport and offline fitting time. The reader stays in the
experiment. All three books are now development material.
