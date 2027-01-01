# Can the verifier read each selection in place?

A sentence can survive a correction word for word. A separate display of
the selection may give it more weight than the surrounding correction.
We test two independent changes to the existing contextual check.

- **Inline** presents the authorized segment once, in its position in the
  original. The surrounding passages carry no IDs and supply no independent
  evidence. No second copy of the selection follows the text.
- **Reason** asks for a short account of what the source establishes, with
  qualifications, before each assessment. It changes the field order and
  instructions together. Field order cannot tell us when the model actually
  decided.
- **Both** combines these changes. This is the primary proposal.
- **Current** uses the gateway request without either change.

The schema keys and accepted values, evidence IDs, exact binding, claim,
heading, source content and programmatic checks remain the same across
conditions. A placement is judged separately from factual content. As in
[the first study](PROOF.md), a pair counts only if the model accepts the
supported filing **and** explicitly rejects its close alternative. Invalid
or missing replies never count as correct. This is an isolated test of the
first structured judgment, without retrieval, repairs or cache hits on
the verdict itself.

## Frozen comparison

The pilot and replica use the odd and even development examples from
[the first study](PROOF.md). Reuse its already recorded current condition,
with the same model, schema, inputs and decoder. Run three variants on the
same examples. These comparisons are exploratory because the current
judgments were collected at a different time.

The transfer comparison fixes **both** against **current** in advance on
48 new, longer pairs. All four conditions can be constructed without a
model. The two transfer conditions are interleaved under one new plan.
The 96 examples have two independent blind label checks. Each check
received a different random ordering and opaque IDs without the authors'
verdicts or rationale. Both matched all 96. These were model checks, not
a human panel. Twenty-two pairs need two sources. Twenty-three change
only the framing outside the selection. Seven languages are represented.
No attempt is repeated to improve a score.

Require at least five more complete transfer pairs, strictly fewer false
acceptances, at most one fewer accepted true filing, no increase in invalid
or missing responses, and at most 1.2 times the total tokens (fresh input,
cached input and output). Report language, joint and framing splits as
diagnostics. Do not substitute whichever developmental variant looks best
for the fixed comparison. Even clearing these screens would require
testing ambiguous quote position, larger inputs, multiple selections,
mixed authority and the actual gateway before adoption.

Research motivations include [context-sensitive verification](https://arxiv.org/abs/2612.27575),
[testing whether evidence changes the prediction](https://arxiv.org/abs/2609.08943),
[excess certainty across conflicting originals](https://arxiv.org/abs/2610.35793),
[source attribution](https://arxiv.org/abs/2606.18037) and
[the limits of committing to an intermediate summary](https://arxiv.org/abs/2608.05353).
The specific rendering and thresholds are local hypotheses.

## Manual run

Start from the [first study](PROOF.md) with an empty private directory for
the new study. Use the same installed CLI, model and per-call guard. Keep
all transcripts outside the repository. The `dry` and `report` modes do
not run inference.

```sh
f=evals/brain-life/stages/source-order.mts
for bank in pilot replica transfer
do
  mkdir -m 700 "$run/$bank"
  node --import tsx "$f" dry "$bank" "$run/$bank"
  node --import tsx "$f" --manual-gpt-6-luna "$bank" "$run/$bank" "$guard"
  node --import tsx "$f" report "$bank" "$run/$bank"
done
```

## What happened

Each row below covers 48 pairs judged with `gpt-6-luna`. In every
condition all 96 calls returned. A malformed reply counts as invalid
and gets no credit. Input includes the wrapper. Cached input varied with
the order of the calls.

| Examples    | Method  | True accepted | False accepted | Complete pairs | Invalid | Fresh tokens | Cached tokens | Output tokens |
| ----------- | ------- | ------------: | -------------: | -------------: | ------: | -----------: | ------------: | ------------: |
| Development | current |            46 |             15 |             32 |       0 |      543,580 |       579,391 |        16,763 |
| Development | inline  |            44 |             12 |             33 |       1 |      457,478 |       662,016 |        16,527 |
| Development | reason  |            46 |              6 |             40 |       1 |      375,035 |       751,488 |        20,397 |
| Development | both    |            48 |              4 |             44 |       0 |      425,638 |       697,600 |        19,774 |
| Transfer    | current |            46 |             18 |             28 |       0 |      347,350 |       781,440 |        16,679 |
| Transfer    | both    |            44 |              8 |             36 |       0 |      361,511 |       766,848 |        20,124 |

On the development pairs, the combination gained 12 complete pairs
and lost none. On transfer it gained nine and lost one, with total
tokens rising from 1,145,469 to 1,148,483. Generated tokens rose by 21%.

| Complete transfer pairs           | Current |  Both |
| --------------------------------- | ------: | ----: |
| One source                        |   11/26 | 16/26 |
| Two sources                       |   17/22 | 20/22 |
| Same selection, different context |    9/23 | 14/23 |
| Different selection               |   19/25 | 22/25 |
| English                           |    9/17 | 10/17 |
| French                            |     6/7 |   6/7 |
| German                            |     2/6 |   5/6 |
| Spanish                           |     5/6 |   6/6 |
| Italian                           |     2/4 |   4/4 |
| Japanese                          |     2/5 |   4/5 |
| Portuguese (Brazil)               |     2/3 |   1/3 |

The transfer comparison avoided ten mistaken approvals at the cost of
two valid ones. We allowed at most one lost approval, so this version
stays in the evaluation. The language groups are too small to rank.
The two new misses have different causes. One explanation extended a
correction about the speaker of one comment to a second comment.
Another accepted the fact of a refund but required proof that the
original record itself had been filed under the proposed section title.
In two other cases both readers extended a qualification to the wrong
subject. These examples suggest testing the scope of a correction and
the meaning a heading adds separately. They do not establish a cause
inside the model.
