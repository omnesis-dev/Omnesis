# What does the original actually say?

An earlier verifier did well at combining [two records](ORDER.md). Its
weakest results involved single records, especially when the meaning of a
quotation depended on surrounding text. Adding more [scope checks](BOUNDARIES.md)
made the verifier reject more supported claims.

This trial asks for one self-contained observation in the source language.
Read it as the statement the writer would still stand by at the end of
the record. Present the whole passage as continuous text, with the original
authorized spans marked in place. Fall back to the structured inline
version if marker symbols are already present. Keep joint records on
that earlier inline version. The request retains its exact evidence
handles, response shape, placement check, binding and parser. A finding
is model output. It cannot become independent evidence.

[PrimeFacts](https://arxiv.org/abs/2605.06006) motivates restating evidence
as an independent premise, [Molecular Facts](https://arxiv.org/abs/2406.20079)
motivates preserving enough context for that premise to stand alone,
and [claim-anchored provenance](https://arxiv.org/abs/2606.23989) explains
the distinction between an accurate pointer and a faithful statement.
The rendering, single-source rule and thresholds are local proposals.
This compares a combined change and cannot separate its individual effects.

## Decision before measurement

On familiar examples run 51 single-source pairs. Reuse recorded inline
decisions for the 45 unchanged joint pairs. Compare against the same 96
gateway and inline decisions as in the previous study. Require at least 82
complete pairs, at least 90 accepted true filings, at most ten false
approvals, no missing or invalid responses and at most 20% more total
tokens than the gateway including cache reads. Report the 51 separately.
These are development examples, including earlier failures that influenced
the design.

Only if this passes, use the reserved 60 pairs in
[the previous protocol](BOUNDARIES.md#before-running) once. Run both full
arms in shuffled order. Require at least six more complete pairs, fewer
false approvals, at most one lost correct approval, no additional missing
or invalid responses, complete usage and at most 20% more total tokens.
One reserved example (g01) was visible in a data inspection. Report the
comparison with that pair removed too. Keep the same absolute improvement
requirement in this sensitivity check. The model never receives a label
or an author explanation. A pass warrants further validation of other
document shapes and transports before changing the gateway.

## Manual comparison

Follow [the earlier procedure](ORDER.md#manual-run), using
`f=evals/brain-life/stages/premise.mts` with separate private directories
for `familiar` and `new`. Use the [inline results](ORDER.md) for the
unchanged familiar joint requests. Each fresh dry run locks the full
request set. A started model turn cannot be sampled again. Unit tests
are mechanical and do not contact a model.

## Result

| Development request            | Complete single-record pairs out of 51 | Valid approvals | False approvals |
| ------------------------------ | -------------------------------------: | --------------: | --------------: |
| Gateway                        |                                     27 |              49 |              22 |
| Inline with finding            |                                     38 |              47 |               9 |
| Marked passage and restatement |                                     29 |              42 |              15 |

All 102 fresh responses parsed. They consumed 368,871 uncached input
tokens, 827,904 cached input tokens and 18,897 output tokens. Reusing the
unchanged inline decisions on 45 joint pairs gives 71 complete pairs out
of 96, 87 valid approvals, 18 false approvals and 2,299,218 total tokens.
The comparable inline reader reached 80, 92 and 12 respectively. This
variant lost nine correct pairs on the very cases it set out to improve.
It misses the development thresholds. We did not open the reserved
comparison or change the gateway based on these results.
