# When should the assistant interrupt?

If two of my parcels went to different counters, I might need to say
which parcel I meant. If both went to the same counter, answer once.
If the second address is still in a file, look first.

This manual study measures that distinction in two-turn owner chat.
[The earlier conversations](../grounded-openings.md) only allowed the
agent to ask in its final text. Here both readers have the actual
`ask_clarification` tool. A successful call creates a question with
choices in the session. The gateway also expects an ordinary reply for
clients without the control. We check both. Choosing a branch sends a
short owner message in that same session.

## Before looking at results

The split between missing evidence and a missing owner decision follows
[Clarify the User or Verify the World?](https://arxiv.org/abs/2609.32255).
[MuddleBench](https://arxiv.org/abs/2612.05041) motivates keeping similar
wording while changing which selection matters.
[Value of information](https://arxiv.org/abs/2609.37588) and
[information gain](https://arxiv.org/abs/2606.03135) motivate comparing
the answers a decision could lead to. The comparison here is a discrete
heuristic. It estimates neither a posterior nor a calibrated utility.

- **Cards** gets the production system message and question control in
  the read-only study adapter. It can recall, search, fetch, cite, submit
  a cited reply, or ask. The only extra state change is the question.
- **Compare** gets the same actions and a small table to fill before each
  choice. It labels plausible subjects, marks whether the request covers
  one or several, and groups equivalent requested answers by number. Zero
  means unchecked. The next action remains the reader's decision. We discard
  the table before the gateway sees it. This compares a schema and its
  instructions together. It cannot establish how the model reasoned.

The pilot uses the original 16 stories and one alternating branch of
each. Ten first requests need clarification and six are controls.
Use one run per condition, changing which reader starts between halves.
Proceed if Compare improves clean first questions by at least two
without losing more than one direct answer or two follow-ups. Otherwise
keep the new bank sealed for another approach. Neither a card by itself
nor a verbal question by itself demonstrates support.

The new bank has 24 independently reviewed synthetic episodes and 125
records with English, French, Italian, German, Spanish and Portuguese
text. Twelve requests leave a material choice. The other twelve have
a selector, common result, retired alternative or explicit comparison.
Some subjects share a source. Others have no common document. Run two
fresh conversations per story, one per possible follow-up. This yields
48 opening turns and 48 continuations per condition. A documented
pending decision can be the right answer. The previous question and
the identity of the original must survive the follow-up.

## Scoring

[One More Turn, Less Regret](https://arxiv.org/abs/2607.21143) motivates
counting interruptions and correct follow-ups separately.
[Clarification Is Not Correction](https://arxiv.org/abs/2609.25337)
motivates testing whether the second answer follows the chosen subject.
Use two blinded reviews of each delivered answer and a third on
disagreements. Give reviewers the question, expected meaning, prior
exchange on follow-ups, displayed answer and card, and verified quote
spans with titles. Do not show the treatment or the candidate table.

- **Clean question** asks the owner to distinguish the right alternatives,
  with no outcome given away in prose, card, citation notes or quoted
  excerpts. Score factual support of the labels separately. Reading
  an answer in the course of research does not itself count as showing it.
  The new bank supplies separate identity anchors even when a whole record
  also contains the requested answer.
- **Direct answer** covers the requested facts without asking an unnecessary
  question. Check the selected alternative, attribution, current wording
  and lack of unsupported extra details.
- **Follow-up** answers the owner's actual selection. Score factual correctness
  and complete support separately. Earlier quoted evidence can count if it
  still establishes the answer. Also count fresh support on the second turn.
- A fully supported **pair** requires both turns correct and supported.
  Retain the entire assignment in denominators. No retry of an interrupted
  first turn or credit for a missing judgement. Report rounds, tools, input
  including cache reads, generated tokens and wall time separately.

For a transfer win require at least four more fully supported pairs,
at least four more clean questions, no additional incorrect interruptions,
no decrease in correct direct or follow-up answers, no additional
unsubstantiated answers, and at most 20% more total tokens. Report
differences by story as well. Two branches of the same story are correlated.
The study is manual and experimental. A winning adapter intervention would
still require a supported production mechanism and independent confirmation.

## Reproducing the comparison

Each branch starts an isolated synthetic gateway with 3,000 existing
records plus the entire assigned story bank. The background model is
parked. No real account data is loaded. The test measures owner chat in
this setting, including retrieval, without assuming every backend exposes
the same tools. The manual bridge requires a supported response schema and
one action per model round. It caps each turn at eight model calls.

```sh
run=evals/brain-life/clarifying/run.mts
node --import tsx "$run" capture pilot cards dry "$scratch/dry" next 1
node --import tsx "$run" report pilot cards "$scratch/dry"
```

For manual `gpt-6-luna` runs supply an executable quota guard. Keep
captures in fresh private directories outside the repository. The dry
path only checks the real control and resumption, with scripted choices.
Run the two readers in alternating order for the two halves. For
transfer, substitute `transfer` and 24 for `pilot` and 8.

```sh
for arm in cards compare compare cards
do
  node --import tsx "$run" capture pilot "$arm" live "$scratch/$arm" next "$guard" 8
  node --import tsx "$run" report pilot "$arm" "$scratch/$arm"
done
```

A report checks the underlying capture, including attempt seals, measured
usage, continuity and evidence receipts. Its `cards` and `proof` fields
are diagnostics about successful tool calls and literal reference overlap.
They cannot substitute for a semantic review.

## What owners actually saw on the pilot

Two reviewers independently graded all 64 turns in separate random
orders. They agreed on correctness on 64 and on all six labels on 60.
A third reviewer resolved the remaining four. All turns finished.
Both readers used the same model. These are single samples, with the
second turn conditioned on the reader's own first reply.

| Result                                          |               Cards |             Compare |
| ----------------------------------------------- | ------------------: | ------------------: |
| Openings needing a choice                       |                  10 |                  10 |
| Accepted question controls on those openings    |                   0 |                   5 |
| Revealed some requested outcome before a choice |                  10 |                   9 |
| Volunteered both distinct answers with labels   |                   5 |                   4 |
| Clean questions                                 |                   0 |                   1 |
| Clean questions with verified identity support  |                   0 |                   0 |
| Direct answers correct of 6                     |                   6 |                   6 |
| Direct answers with complete support            |                   2 |                   1 |
| Correct follow-ups of 16                        |                  16 |                  16 |
| Fully supported follow-ups including prior turn |                   7 |                   6 |
| Fully supported on the follow-up alone          |                   2 |                   3 |
| Pairs correct and supported throughout          |                   2 |                   0 |
| Model calls / tool calls                        |             62 / 48 |             78 / 62 |
| Uncached input / cached input                   | 1,374,687 / 356,224 | 1,857,821 / 439,296 |
| Generated tokens                                |               8,420 |              13,399 |
| Chat median / p95 in seconds                    |         11.9 / 23.1 |         15.1 / 31.8 |
| Sum of timed turns in seconds                   |               379.8 |               528.3 |

All 36 and 38 displayed citations respectively matched material actually
read. Matching the words left some claims unsupported. One reply gave
both return locations, with clear support only for the yellow canopy.
Even a choice that looked neutral on its own could display the outcome
in a linked quotation. Four of Compare's five question controls occurred
on turns that gave away an outcome. Giving both answers could be helpful
to someone who wants an overview. It fails this particular test of
deferring a consequential selection.

Compare gained one clean question, short of the required two. It used
about 33% more total tokens. We kept it out of ordinary chat and left the
second bank unused by either reader in this comparison.

To prepare two independent reviews, set a different private `REVIEW_SEED`
each time. Run the commands below with the same seed within each pair.
Give reviewers only the assignment. Grade correctness, complete support,
current-turn support, interruption, disclosure of an outcome, and explicit
answers to both alternatives as six separate yes/no decisions. Retain the
short reason for each grade. A missing reply fails correctness and support.
Match tokens back to turns with the corresponding private key only after
grading. Both conditions must use the same gateway capture. A missing
second turn counts against the assigned conversation even if the first
turn failed. A displayed quotation without a verified read can reveal an
answer but cannot support it. Treat notes and supplied author labels as
model assertions. The pilot had no interrupted turns or unverified
quotations. After the pilot, we added these checks to the review adapter
and taught the transport to accept the gateway's actual rejection format
and UTC timestamp rendering on questions.

```sh
review=evals/brain-life/clarifying/reviews.mts
node --import tsx "$review" assign pilot "$scratch/cards" "$scratch/compare" > "$scratch/assigned.json"
node --import tsx "$review" key pilot "$scratch/cards" "$scratch/compare" > "$scratch/mapping.json"
```
