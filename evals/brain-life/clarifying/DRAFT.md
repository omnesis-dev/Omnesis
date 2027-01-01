# Drafting a claim with its supporting words

The [first conversation comparison](README.md) improved the number of
question controls while most readers still saw the outcome. Exact,
legitimate citations also missed part of many answers. This trial changes
how the reader prepares actions before they reach the same gateway.

[Explicit Evidence Grounding](https://arxiv.org/abs/2606.07130) motivates
a structured link between writing and citation.
[CAGE](https://arxiv.org/abs/2607.24236) motivates making an attribution
map before delivery. [Citation granularity](https://arxiv.org/abs/2604.01432)
motivates allowing several passages when a short extract loses a condition.
[Value of information](https://arxiv.org/abs/2609.37588) motivates the
choice rule. The protocol is a local proposal inspired by these ideas.

## Two readers

Both readers get the same owner tasks, gateway, model, lookup tools,
source material and round cap. **Cards** uses the earlier reader with
ordinary calls and replies. **Draft** asks the model to look up originals
or specify a proposed delivery.

- The reader names the plausible subjects and groups identical requested
  outcomes by number. If the request is for **one** subject and the groups
  differ, the adapter discards any drafted answers. It records only the
  submitted identity excerpts. After a matching success it sends a
  question with the proposed labels. After a second matching success
  it repeats the question and alternatives as ordinary text.
- For a direct answer, each sentence needs one or more original excerpts.
  The adapter removes identical citations, keeps order and submits the
  reply with all the selected excerpts in one request when supported.
  Otherwise a successful citation batch must precede the text.
- A failed receipt drops the remaining actions. The reader gets whatever
  budget remains for correction. A changed conversation cannot spend a
  prior plan. With fewer than three rounds left and no continuation,
  the ordinary response format applies. Bad plans count as failures.
- The model may say it lacks enough information. It can still overlook
  alternatives or use that reply to guess. It can submit a revealing
  label, overbroad identity quote or incomplete evidence. The gateway
  verifies readings and quoted words. Only the blind review tests whether
  the words establish each claim. A successful tool call gets no credit
  for judgment by itself.

Every dispatch consumes one of eight slots, even an automatic continuation.
In live captures the report separates fully metered model calls from known
zero-token continuations. Every slot still requires the local guard and
reservation. Dry captures use only scripted replies. The comparison changes
the instructions, format and dispatch policy together. It does not identify
the effect of any one of them.

## Decision before running

Use fresh runs for both conditions. Reuse the same 16 pilot stories and
the same alternating follow-up selection. Run eight conversations per
block in the order Cards, Draft, Draft, Cards. Keep the [earlier grading
instructions](README.md#scoring), including independent shuffled reviews
of each turn, arbitration of disagreements and fixed denominators.

Proceed beyond the pilot only if Draft gains at least three clean questions,
at least two clean questions with fully supported labels, and more fully
supported pairs. Allow at most one lost correct direct answer and two lost
correct follow-ups. Require no more than 20% extra tokens including cache
reads and generation, and complete usage. Treat missing deliveries as
failures. A larger accounting problem invalidates a cost win.

If the pilot passes, use the 24 new stories and both branches. Reverse
the treatment order with blocks of 24 conversations. Use the previous
transfer criteria unchanged. This comparison has one draw per arm per
conversation and uses related cases. Before production use we would still
need to demonstrate the same behavior on supported model transports.

## Run manually

Use a private scratch directory and guard as in the previous study.
The first synthetic session exercises a real question, its fallback
reply, and fresh reading after the owner responds.

```sh
runner=evals/brain-life/clarifying/plan.mts
node --import tsx "$runner" capture pilot draft dry "$scratch/check" next 1
for arm in cards draft draft cards
do
  node --import tsx "$runner" capture pilot "$arm" live "$scratch/$arm" next "$guard" 8
  node --import tsx "$runner" report pilot "$arm" "$scratch/$arm"
done
node --import tsx "$runner" assign pilot "$scratch/cards" "$scratch/draft" > "$scratch/assigned.json"
node --import tsx "$runner" key pilot "$scratch/cards" "$scratch/draft" > "$scratch/mapping.json"
```

Use a private `REVIEW_SEED` per reviewer. Keep keys separate until
grading is complete. For each follow-up include the actual preceding
answer and visible proof from that session.

## Pilot result

Two independent model readers saw different permutations and agreed
on all 64 assigned turns, including three missing deliveries. A clean
question has to distinguish the alternatives without revealing any
requested result, even in the visible quotations. A supported answer
must be both correct and justified by the displayed excerpts.

| Measure                                       | Cards | Draft |
| --------------------------------------------- | ----: | ----: |
| Clean first questions out of 10               |     0 |     2 |
| Clean with both labels supported              |     0 |     2 |
| Correct direct answers out of 6               |     6 |     2 |
| Supported direct answers                      |     4 |     1 |
| Correct follow-ups out of 16                  |    13 |    12 |
| Supported follow-ups, allowing earlier quotes |     7 |    10 |
| Both turns correct and supported out of 16    |     2 |     3 |

Eight Draft opening replies used no tools. These included every
incorrect direct reply. Draft asked three times on follow-ups where
the choice had already been made. Its five opening questions included
three where the displayed naming quotations themselves gave away
an outcome. Scope and grounded delivery need separate tests.

Cards lost an opening to a model failure, leaving the follow-up
unreachable. A different follow-up was interrupted. Two calls had
unknown usage. Nothing was rerun. The minimum observed Cards cost was
1,802,917 tokens and Draft used 1,905,048 including cache reads.
The relative cost is unknown. Removing both affected stories from both
arms leaves two and three fully supported conversations respectively,
13 and 10 correct follow-ups, seven and nine supported follow-ups,
and the same direct answers and clean questions as above. The gain in
supported follow-ups did not offset the loss of direct answers. The
pilot missed its thresholds. No reserved conversation was run.
