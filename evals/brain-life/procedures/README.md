<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Can the assistant learn how to look up a new answer?

Suppose you repeatedly ask about equipment for different rehearsals. A
schedule lists references for costumes and for instruments. Can the
assistant learn which reference to follow from documents it used to answer
older questions? Can it notice when the group reorganises the schedule?

This is a manual experiment. It compares first reads using the gateway's
ordinary lexical search pipeline, knowledge recall tool, live document
reader, passage selection and citation receipts in memory. The additional
proposals and their training data stay in the evaluation. No network,
embedder, model, existing installation, or saved output is needed.

```sh
OMNESIS_RUNTIME_MODE=test OMNESIS_TELEMETRY=off node --import tsx evals/brain-life/procedures/run.mts study --full
OMNESIS_RUNTIME_MODE=test OMNESIS_TELEMETRY=off node --import tsx evals/brain-life/procedures/run.mts transfer --full
```

## Histories

Four independent model authors invented 16 recurring activities in seven
languages. Each has six episodes. Each episode has an overview with two
links in varying order, a note for each link and two concrete questions.
Each bank has eight activities. A reader saw just a question, an overview
and two notes in random order. Two independent readings for each of
192 questions agreed with the writers on the relevant note. This checks
intended relevance. The construction deliberately favours recurring
formats and a recurring word in questions of the same kind.

Think of an owner catching up on four activities at once. The system gets
24 idealised demonstrations from the first three episodes of each, with
the question and two records a previous answer cited. These are scripted
successes. It does not see the desired answer or any record choice for
the next three episodes. It sees the same 24 demonstrations in shuffled
order for each of the 24 later questions in that batch. Documents from
all eight activities are already searchable. This tests applying an earlier
method to a new question in a fixed library. It omits the cost of obtaining
the demonstrations.

## Methods

- **Current** uses the gateway as it stands. **Literal** also checks up to
  three references from each leading body for missing question terms.
  **Both** tries to include both destinations within the same read limit.
- **Learnt** compiles an operation with a fixed input channel, recurring
  title word, question cue, word preceding the reference, and destination
  channel. At least two earlier episodes must support the operation.
  A counterexample vetoes it. A contrast with another role is required,
  with two contrasting episodes for the label-only method.
- **Checked** requires a distinctive recurring word at the destination.
  **Paired** compares current destinations against the two sets of old
  examples and abstains on conflict. **Adaptive** can reverse the choice
  if the two destinations support the reverse mapping. These last two
  compare recurring words or word stems. All proposals are subject to
  the ordinary read limit and selection protections.
- Extra diagnostics give the pair rule priority over an existing proposal,
  ask for the query cue at one or more earlier destinations and none on
  the other side, or change the training history.
  The latter can leave just one demonstration per episode, remove a third,
  rotate questions across examples, remove one record per pair, swap
  questions within the same episode or substitute a sibling question in
  one out of four examples. The sibling swaps keep plausible references
  but teach the wrong intent.

For each question we verify that ordinary searches and candidate sets agree.
We rotate method order and require a current read receipt and the actual
supporting text in each returned original. **Complete** needs both records.
**Clean** also requires leaving the other role's note and every conflicting
copy closed. Each new conflicting document counts even if a different one
was already open. A proposal
alone earns no credit. A read may already have been selected or another
protected read may prevent the exchange. A clean read still cannot prove
that the eventual answer would be correct.

## Decision before transfer

The primary comparison is adaptive against current at four reads. Compare
the same methods after silently exchanging the two role names in the
current overview, concealing them both and duplicating the reference in
another title. The full run also tests the normal case at three and six
reads. We charge training on every lookup and measure it separately.
An interactive implementation would also need to keep every demonstration
current and permitted. This study uses an immutable snapshot.

Require three additional clean reads on each normal set, no lost complete
or clean reads, no added competing notes and no incorrect proposals under
any change at four reads, and no loss of complete reads at either other
budget. The median time including training must stay below twice the
current median. We also require a gain with one demonstration per
episode, and no added competing reads with a quarter of the questions
misassigned. A systematically inverted history is a separate diagnostic.
These are local rollout criteria. Scores from development informed the
methods and the thresholds. Both banks will be reported.

[HyperHarness](https://arxiv.org/abs/2611.29062) motivated personal lookup
procedures. [From Memory to Skills](https://arxiv.org/abs/2607.16621)
and [Reglos](https://arxiv.org/abs/2611.06049) motivated counterexample
checks and transfer. [Memorizing Who, Knowing How](https://arxiv.org/abs/2610.20022)
motivated combining an earlier procedure with a new episode.
[Budgeted context restoration](https://arxiv.org/abs/2607.16848)
motivated the read limits and the cost of compiling each procedure.

## What happened

At four reads the method that learned a label without looking at the
destination helped on ordinary cases. Swapping the meaning of the labels
made every new suggestion from that method point the wrong way. The
adaptive version avoided those wrong suggestions in both sets and rescued
the same number of requests as before the swap. It still improved only
one additional question on transfer.

| First batch             | Study complete | Study clean | Transfer complete | Transfer clean |
| ----------------------- | -------------: | ----------: | ----------------: | -------------: |
| Current                 |             28 |          24 |                33 |             32 |
| Literal                 |             29 |          24 |                33 |             32 |
| Both destinations       |             29 |          22 |                35 |             30 |
| Learnt label            |             33 |          29 |                37 |             36 |
| Check destination       |             31 |          27 |                34 |             33 |
| Compare destinations    |             31 |          27 |                34 |             33 |
| Adaptive                |             31 |          27 |                34 |             33 |
| Learnt label after swap |             28 |          22 |                33 |             30 |
| Adaptive after swap     |             31 |          27 |                34 |             33 |

Each column is out of 48. The label-only method suggested 24 and 17
incorrect routes after the swap. Existing selection rules prevented many
of them from entering the answer context. Seven and six extra competing
notes still reached it. With duplicated references or hidden labels the
adaptive method made no proposals. An initial score for the duplicate
test counted only the original competing note. Counting both copies as
well left 7 and 11 clean reads in each arm, down from 19 and 30 under
the narrower measure. No other control changed. Reducing the demonstrations to one
per earlier episode improved clean reads from 24 to 25 on study and
left them at 32 on transfer. Substituting the other question on every
fourth demonstration gave the same counts. Inverting all the prior
question assignments added four and one competing notes respectively.
Plausible, internally consistent mistakes in the demonstrations are a
serious limitation.

At three reads the adaptive method raised complete reads from 20 to 22
and from 27 to 28. At six, 34 rose to 38 and 34 to 35. We observed no
lost complete reads for this method at those budgets. More reading also
brought more distractions. The current reader's clean score on transfer
fell from 32 at four reads to 28 at six.

On the four-read comparison, median latency including compiling the
program grew from 8.28 to 13.61 ms and from 9.26 to 13.91 ms. These are
local in-process timings on a small index during other work. They exclude
model cost and network or reader-worker scheduling. Only the gain on
study reached three questions. The transfer improvement and sparse-history
test missed the stated thresholds. We kept the program out of the gateway.
