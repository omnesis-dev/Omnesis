# How far does a correction reach?

A diary entry describes two handovers. A correction retracts only one.
When the entry is used for both subjects, a cautious reader can discard a
true statement along with the mistake. An equally real risk runs the
other way. Treating a heading as a harmless label can turn an idea into
a commitment.

[The earlier test](ORDER.md) made progress with an inline display but
lost too many true statements. Here the verifier receives that display
and two additional directions. It identifies which statement each
qualification governs. It checks what extra facts the heading would
communicate, separately from whether the source uses those words.
The response schema, evidence permissions and parser remain fixed.
[CondRelBench](https://arxiv.org/abs/2611.18620) motivates testing scope.
[Evidence-force calibration](https://arxiv.org/abs/2605.28044) motivates
near matches with different evidentiary force.
[FACTWASH](https://arxiv.org/abs/2608.03372) motivates preserving who
reported something. The exact procedure and cutoffs are local proposals.

## Before running

Use the previous 96 pairs for development. These include examples that
motivated the changes. Compare the new version to recorded gateway and
inline-plus-reason judgments on exactly those cases. Keep them out of the
confirmation score. On development require ten more complete pairs than
the gateway, strictly fewer mistaken approvals, no more than two fewer
valid approvals and no more than one additional invalid or missing reply.

For confirmation take 60 new pairs from three independent authors and
prepare both the existing gateway request and the new request. Lock every
label before running, using two independent model reviews of differently
shuffled individual filings. Resolve disagreement without inspecting any
experimental answers. Use one interleaved pass. Score both the supported
filing and its minimally different alternative correctly for a complete
pair. Require at least six more complete pairs, fewer false approvals,
no increase in invalid or missing replies, no more than one fewer valid
approval and at most 20% more total tokens. Report losses as well as gains.
A change that passes would still need testing in the real gateway and on
more complicated source layouts. Keep all runs out of correctness CI.

## Reproducing the comparison

Each judge read the 120 new filings separately without expected labels
or author explanations. Both matched all 120. These were model reviews,
not independent human assessments. The new set covers seven languages.
Thirty pairs require two records. In 27 pairs the selections are
identical and the surrounding text changes.

Follow [the manual study procedure](ORDER.md#manual-run). Set
`f=evals/brain-life/stages/boundaries.mts` and use a new private
directory for each of `familiar` and `new`. Dry and report modes do not
contact a model. The first bank generates only the new condition. Reuse
the earlier recorded comparisons according to the assignment above.

## Development result

The extra instructions cost five correct approvals. They prevented two
more false approvals compared with the inline version. That trade fell
below the required 90 correct approvals. We stopped before confirmation
and kept the 60 new pairs unused for a different experiment.

| Request             | Both decisions right | Supported kept | Unsupported approved | All tokens |
| ------------------- | -------------------: | -------------: | -------------------: | ---------: |
| Gateway             |                   60 |             92 |                   33 |  2,285,203 |
| Inline with finding |                   80 |             92 |                   12 |  2,291,495 |
| Added scope checks  |                   78 |             87 |                   10 |  2,318,330 |

Each row includes 96 supported and 96 unsupported filings. Every response
parsed. Tokens include input, cache reads and output on separate runs.
Across the 32 cases where only surrounding context changed, the extra
checks reduced correct approvals from 29 to 26 with the same seven false
approvals as the inline version. Asking for greater caution can lose valid
information without improving detection of a misleading context.
