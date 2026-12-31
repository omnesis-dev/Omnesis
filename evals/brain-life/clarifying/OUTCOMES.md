# Let a table decide what to ask

A reader can have two accurate answers and still answer the wrong
question. In the [quoted name comparison](NAMING.md) both answers
appeared in five of ten requests requiring clarification. In a
[controlled reading](../interpretations/) the model did better when it
solved each interpretation separately and a short program decided
between search, an answer and a question. Can that idea work during
an actual conversation?

## Algorithm

For each new message request a lookup first. The model can then look
again or complete the following table in private. Each group contains
one distinct outcome on the requested fields. It lists all compatible
subjects with that outcome, an exact identifier from each original and
a proposed answer with supporting quotations. It also supplies a short
neutral choice prompt. Do not ask it for an action label.

- For one group, present the common answer. Require evidence for the
  identities and the shared result.
- If several groups would give different answers, send the identities
  to the citation tool and wait for acceptance. Present the prompt with
  the accepted names only. The proposed answers and their additional
  excerpts stay out of the response.
- For a requested comparison, present the grouped answers instead. The
  model has to copy the words requesting it from the current message.
  Matching that substring cannot verify the intended meaning.
- The same insufficient-information response, round limit, repair
  opportunity and ordinary fallback as before apply. The model might
  choose to group unlike outcomes, omit a candidate, miss a selector or
  reveal information in the prompt or names. The table can still fail.

[Uncertainty and answer disagreement](https://arxiv.org/abs/2608.11631)
motivate grouping by outcome. [Expected information gain](https://arxiv.org/abs/2507.06467)
and [counterfactual clarification](https://arxiv.org/abs/2609.24290)
motivate asking only about distinctions that would change the answer.
[Hidden requirements](https://arxiv.org/abs/2609.05258) motivate checking
unwarranted assumptions. This uses the grouping judgment of a single
model and a fixed decision rule. It does not estimate a probability of
each outcome.

## Before the comparison

Keep the [same evidence tests and pilot criteria](NAMING.md). Compare
Outcomes to a fresh Cards control on the familiar 16 conversations. Use
four blocks of eight, Cards first and last. Keep blind review independent
of real tool success, require a third reviewer on disagreements and
count every assignment. No run is replaced or discarded. Record full
token use including wrapper and cache. If this clears all thresholds,
freeze it on the 24 reserved stories and both continuations, Outcomes
first and last. The reader has no access to the expected answers.

Use the [manual procedure](DRAFT.md#run-manually) with `outcomes` for
the treatment and `assign-outcomes` and `key-outcomes` for blinded
review. These manual comparisons run outside the scripted test suites.

## Result

Two independent model reviewers agreed on all 64 assigned turns. Review
includes the actual labels and excerpts shown. One local quota check per
arm timed out. Cards lost one opening and its continuation, Outcomes one
follow-up. Count all three as failures. No usage from dispatched model
calls was missing. A correct direct answer can still lack support.

| Measure                                                |     Cards |  Outcomes |
| ------------------------------------------------------ | --------: | --------: |
| Clean question of 10                                   |         1 |         4 |
| Clean and supported                                    |         0 |         4 |
| Both answers revealed                                  |         6 |         2 |
| Correct direct answer of 6                             |         6 |         6 |
| Supported direct answer                                |         0 |         5 |
| Correct follow-up of 16                                |        15 |        14 |
| Supported follow-up using current and earlier excerpts |         4 |        10 |
| Supported follow-up using only this turn’s excerpts    |         1 |        10 |
| Both turns correct and supported of 16                 |         0 |         6 |
| Model requests                                         |        65 |        91 |
| Local continuations                                    |         0 |        14 |
| Tool calls                                             |        48 |        94 |
| Uncached input tokens                                  | 1,432,151 | 2,402,188 |
| Cached input tokens                                    |   427,520 |   477,056 |
| Generated tokens                                       |     9,257 |    17,722 |
| Total tokens                                           | 1,868,928 | 2,896,966 |

Excluding both affected stories in **both** arms for a sensitivity check
leaves the same zero versus six supported pairs out of fourteen. The
procedure still left six of ten ambiguous openings unresolved or answered
prematurely. It also used 55.0% more tokens, above the 20% limit.
The control in this small familiar sample did worse on support than in
[the previous trial](NAMING.md#result). The gain needs replication.
We left the reserved stories untouched and the algorithm out of chat.
