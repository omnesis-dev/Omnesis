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
