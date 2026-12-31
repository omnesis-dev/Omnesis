# What if the model only writes the page?

A small experiment separates two skills. A good editor can connect a date
change with the promise it affects. A capable operator can find the right
page, read the originals, fill in revision numbers and use the tools in
order. The [open maintenance trial](README.md) measures both. This one gives
the editor the relevant source group and a deterministic operator.

The distinction matters for the cost of failure. On two autonomous attempts
the model process stopped after 9 and 59 completed requests. Neither reached
the first settled date. The second recorded 2,800,431 uncached input tokens,
173,568 cached input tokens and 16,695 output tokens before the last request
of unknown cost. Tool descriptions took 4,478,889 of 8,785,724 prompt bytes.
Those are partial costs, not a baseline score or a price for a full run.

## Decision before measurement

The first response protocol asked separately for a complete list of claims
and the IDs to remove. Each arm reached one settled date. On date two, Full
both retained and removed nine IDs and Delta did so for one ID. The validator
refused both. Full consumed 24,804 input and 1,571 output tokens. Delta used
24,432 input and 1,384 output tokens. Neither has a quality score.

For the next comparison, restart both policies on empty gateways. Preserve
the hypotheses and thresholds below. Use one required decision per existing
claim. The controller supplies the slots and keeps their order. The model
can retain a slot, replace its text and evidence together, or withdraw it
with a reason. Once an original changes or disappears, retaining its slot
without an explicit assessment is impossible. New facts follow at the end
and cannot take a previous ID. Both arms use this protocol. Record counts
of completed dates, refusals and costs even when one policy fails.

Use one six-date trajectory per policy in this order. Read the same sequence
of arrivals from an empty gateway, with the same owner, model, page limits
and clock as the staged transfer. Keep the three final questions, grading
keys and future records out of each draft.

- **Full** gives the model the prior draft and every current original on
  each date.
- **Delta** gives it the prior draft, new or revised originals and withdrawal
  notices. Earlier records survive as citations only if the page retained
  them. The output schema cannot reveal uncited older identifiers.

The model chooses a title and scope at the outset. Once per date it returns
an initial page or one decision per prior claim plus additions. The result
has at most 18 claims, with source identifiers and reasons for removed claims. Both policies operate on a single supplied subject. The
synthetic fixture provides the record group, dates and notices directly.
A previous draft is the editorial input on the next date. A separate check
counts a draft as installed only if the gateway has the same page title,
markup and current positive evidence links for every cited claim. A malformed
draft ends the attempt. A page the gateway did not accept earns no credit
for installation. Never repair a draft with a second model response.

The controller uses ordinary directory, candidate, evidence, editing and
settlement operations against a real gateway. It can ask for the existing
page to receive a review. Only an offer from the engine permits revision.
It reads the originals cited by the proposed page again for their live
versions. This work still costs local time. Its tool requests run on a
scripted backend, with zero model tokens. The model never reads those tool
definitions or responses. This distinction follows the separation between
generation and execution dependencies in [AgentPRO](https://arxiv.org/abs/2611.00628)
and bounded interfaces in [SkillSmith](https://arxiv.org/abs/2605.15215).
Checking each prefix follows the online evaluation principle in
[LifeDialBench](https://arxiv.org/abs/2604.11182).

Primary comparison is the number of dated targets with complete proof in
the **stored** library, including revisions and withdrawals. Also report
the number of supported claims, current pages, additions, losses, earlier
claims retained, tool refusals, model calls, tokens and gateway actions.
Compare the owner's final answers with and without maintenance separately
within each run. The reader sees neither the draft nor the expected answer.

Advance the smaller policy to a separate trial only if all six pages match
what landed, total writer tokens fall by 20% or more, it loses no more than
one fully proved target overall, adds no unsupported claim or obsolete
statement after a withdrawal, and introduces no new unsupported final answer.
One project cannot qualify a production change. There is no test of finding
the group, deciding whether the wiki needs a new subject, creating tasks or
skipping an unimportant update. Record any failed, incomplete or ungraded
trajectory separately from a valid score.

## Reproduce

Run outside CI. The first two captures below use a deterministic quote
writer. They exercise both policies without any language model.

```sh
scratch="$(mktemp -d)"
transfer=evals/brain-life/open/transfer.mts
stream=evals/brain-life/open/stream.mts
for arm in full delta; do
  node --import tsx "$transfer" "--$arm-draft" capture dry "$scratch/$arm" 6
  node --import tsx "$transfer" inspect dry "$scratch/$arm" 6
  node --import tsx "$stream" --staged inspect dry "$scratch/$arm/writer" 6
done
```

For a separately authorized paid study use a fresh path for each policy
and an absolute quota guard. Execute each stage in order. Use `arm=full`
first, then `arm=delta`. Stop on error. Never reuse a capture directory.

```sh
dir="$scratch/live-$arm"
node --import tsx "$transfer" "--$arm-draft" capture live "$dir" 6 "$guard"
node --import tsx "$transfer" inspect live "$dir" 6
node --import tsx "$stream" --staged inspect live "$dir/writer" 6
node --import tsx "$stream" --staged review live "$dir/writer" 6 "$guard"
node --import tsx "$transfer" review live "$dir" 6 "$guard"
node --import tsx "$stream" --staged report live "$dir/writer" 6
node --import tsx "$transfer" report live "$dir" 6
```

The capture binds each input and output to its dated prefix and previous
draft. The ledger records usage before checking claim syntax. A reservation
without a response has unknown cost. In this variant `writer.calls` and
writer tokens cover draft generation. `controllerTurns`, `context` and
individual tool decisions describe scripted work. The review counts and
reader costs are separate. Keep all receipts private.

## What the two page editors actually did

One paid run per policy on the same six dates. These are development
measurements. The grading model is from the same family as the editor.
A correct reservation or a stored reference alone gives no proof credit.

| Across all dates                                          |           Full |          Delta |
| --------------------------------------------------------- | -------------: | -------------: |
| Installed pages                                           |            6/6 |            6/6 |
| Draft input bytes, including format                       |         74,176 |         46,557 |
| Writer input + output tokens, none cached                 | 84,442 + 4,363 | 76,608 + 3,718 |
| Writer model calls / model time                           |     6 / 92.5 s |     6 / 80.5 s |
| Local controller turns                                    |            213 |            229 |
| Dated targets covered in meaning                          |          33/45 |          27/45 |
| Complete proof / first appearances                        |           6/15 |           4/15 |
| Complete proof / revised targets                          |          20/30 |          15/30 |
| Complete proof / all targets                              |          26/45 |          19/45 |
| State, open, uncertain, distinctions, resolved with proof | 14, 1, 1, 1, 9 | 12, 1, 0, 1, 5 |
| Supported, overstated, unclear, contradicted passages     |   60, 12, 1, 0 |   41, 15, 0, 0 |
| Writer review calls, separately metered                   |             64 |             52 |

Delta reduced draft input bytes by 37.2% but saved only 9.5% of total
writer tokens. It lost seven fully proved targets and produced three more
overstatements. Do not advance it. The final short page kept a 45-second limit and the single
playback but left out the actual 42-second duration. The longer page
included the duration and supported it with the export log.

Eight targets require a tracked commitment. A page-only writer cannot
pass those. Both scores above retain the misses. On the other 37 targets
the scores were 26 and 19. The 45 dated targets contain **no unchanged
pairs** for the rubric's retention metric. Separately, compare consecutive
installed snapshots by claim ID, exact sentence and sorted original/version
pairs. Full started with 11 claims, kept 26 unchanged across transitions,
revised 28, removed seven and added eight. Delta started with ten, kept 23,
revised 21, removed three and added two. Neither reused a removed ID.
These counts measure editing behavior. A justified removal can be correct.

| Three identical final questions, separate reader samples | Correct and grounded | Exact proof | Model calls | Original reads |
| -------------------------------------------------------- | -------------------: | ----------: | ----------: | -------------: |
| Full, raw                                                |                    2 |           1 |          10 |             27 |
| Full, maintained                                         |                    2 |           2 |           8 |             19 |
| Delta, raw                                               |                    1 |           1 |          11 |             36 |
| Delta, maintained                                        |                    2 |           2 |          13 |             25 |

Both maintained readers missed the second question. The raw controls
themselves differed. This sample cannot establish an answer-rate advantage.
The passage audit checks assertions against the originals cited for them.
Page titles and uncited later contradictions have no separate exhaustive
check. A supported sentence can therefore be out of date.

Two scripted alternatives also stopped here. Crediting every same-batch
review of a page that already cites an input saved ten of 253 turns and
two revisions in one replay. Reusing that credit across distinct
conversation roles and other pending work was unjustified. Sorting the
initial queue by source saved no turns on this stream. Some records joined
after the first page revision, too late for that sort to help. Neither
shortcut changes the product.

## From a page to commitments

A third development arm, `--commitments-draft`, uses Full's evidence.
On each date the editor must account for every previously open commitment
and can propose up to four new ones. It binds each to a different claim.
The host tracks stable IDs, asks for current originals, searches before
creating and checks the exact previous unaccepted suggestion before an
update. If the engine later offers its mirror for review, the controller
can submit the explicit citations of the corresponding claim for that
unchanged description. An ordinary attachment is context. It cannot
earn positive proof credit. No task is accepted by the script. Dates
remain in the prose. This arm does not infer scheduling fields.

The design separates related statements from their support as in
[ROAM](https://arxiv.org/abs/2609.09778). A possible change merits a
different test from a confirmed change, following the evaluation in
[Suggested Change](https://arxiv.org/abs/2610.15710). Always keep unresolved,
withdrawn, finished and merely suggested actions separate.

Use a fresh directory and `arm=commitments` with the commands above.
First require an inference-free run to create, refresh and finish a scripted
task under one ID, with current proof at each step. Then measure all 45
targets, including all eight that require a loop. Carry the experiment
forward only if it beats Full on complete proof, retains at least Full's
26 proved targets on the other 37, proves at least six of the eight loop
targets, installs all drafts and commitments, and adds no invented duty,
unsupported closure or new unsupported final answer. Inspect task changes
against the records even when a dismissal takes them out of the active
snapshot. Report all unsuccessful runs. A single development result cannot
separate the new action interface from the additional instructions about
actors and commitments. The experiment is confined to synthetic data.

### Multi-task rehearsal

A first trial created three suggestions in one batch. The controller used
the first task's read when validating a later task in that same batch. It
stopped at turn 23 before any settled date. The draft cost 12,138 input
and 652 output tokens. A suggested approval check also illustrates the risk
of treating an open question as a new duty. The controller's failure
prevents scoring this attempt.

The next protocol checks the immediately preceding batch read, exercises
three simultaneous synthetic tasks before a measured run, and includes the
gateway's configured fictional owner in the editor's request. The previous
draft editor saw that name only in the records. Require an assigned action
or promise before starting a task, keeping unassigned conditions in prose.
Keep the same thresholds. Do not resume or reuse the previous draft.

After two drafts the next run stopped on its second task update with
a revision conflict. It used 26,178 input and 1,673 output tokens.
A prior mutation can invalidate the evidence for the next operation.
The controller now reacquires the frontier after each update. A
maintenance handoff is terminal for the run. Read the state back before
retrying. Only an explicit refusal of that operation, with the same task
and exact receipt, can authorize the abandoned submission again. A
rehearsal changed three tasks at once, including two with more than
one source, and checked nine installations at six settled dates.

A rehearsal on six dates stopped before installing the sixth draft. The
editor retained or replaced all 17 previous claims and added two. The
parser rejected 19 claims against a limit of 18. It also tried to turn
conditional offers into tasks. The failed attempt used 87,556 input
and 5,402 output tokens and has no quality score. To keep the same
bound without silently losing claims, the next version advertises the
remaining slots to the model, caps additions in the schema and lets an
explicit removal carry one successor with a new ID. All removal and
citation checks still apply. The editor is asked to check the actor,
unmet conditions and whether the purpose was already fulfilled.

The next attempt stopped at the second date (26,386 input and 1,509
output tokens, unscored). A new task repeated the exact title and
claim of a task explicitly left open. Treating only that exact echo
as idempotent left another problem. A run with this change stopped at
date three when a start named a claim that the model had never created.
That cost 41,073 input and 3,124 output tokens, also unscored.

### Attach the task decision to the supporting claim

Remove the second list of proposals. A task is authored directly on the
statement that describes it. A new action carries a title. An existing
one carries the stable key and a disposition. The host binds it to the
resulting claim, checks that all prior open tasks received exactly one
decision, and rejects repeated titles. Keeping a statement alone cannot
carry work forward. No human duty can be inferred from a page edit.
The model still has to choose the right action and evidence. Test
against the original criteria above. Rejected runs are not replayed.

The first inline run stopped after two editor calls (26,333 input and
1,425 output tokens). One claim retained a task and a new claim started
another with the exact same title and a citation in common. No score.
In the next protocol that particular collision refuses the new proposal
but keeps both claims in the wiki. The carried task keeps its own evidence.
Report declined proposals as planned but not installed. Even one such
decline fails the original installation threshold. Different evidence
without overlap and contradictory states still stop the run.

On the sixth date of that run the editor described a refusal in the
wiki but left out the decision about the matching open task. The run
stopped after 87,976 input and 5,107 output tokens. No quality score.
The next experiment fixes each open task to the slot of its existing
claim. That slot can only be revised or explicitly retained with a
decision on that very task. This trades flexibility to merge claims
for a schema that makes omissions and accidental reassignment impossible.
It does not force a particular decision or supply any answer. Measure
against the same thresholds. Read every state change against its cited
records and record every decline.

### Recheck the evidence for a resolved task

The run with fixed slots stopped on date three, after three drafts
and 41,986 input and 2,327 output tokens. An edit invalidated evidence
for a task already marked done. The editor saw only open tasks, so
the controller had no new decision authorizing it to repair that
task's proof. The gateway left work pending for retry. No quality score.

In the next commitments experiment, keep the last explicit outcome
and citations under the task's stable key even if its page slot goes
away. Only a revision or withdrawal of cited evidence sends a closed
task back for review. Include that history in the same editor request
as the page. For each challenged key require an explicit decision
backed by current originals, or an explanation that the outcome is
unsupported. The editor may select different evidence. Missing answers,
contradictions or uncertainty must stop the run without another call.

The controller can reaffirm only the same completion or dismissal.
Read the selected originals and fetch the existing suggestion. Check
the original owner ID, title, state and previous contents. Update the
description and attachments without sending a state change. On an
offered review, read the evidence again before saving the new proof.
Count each requested reassessment once in planned task installations.
Credit it only when the independent snapshot contains that same task,
its exact current claim and attachments, and positive links to the
selected source revisions. Unchanged closed tasks add no requests or
installations. Keep the original criteria, including declined starts
in the denominator, and restart from empty state.

### Put each disputed decision beside its surviving evidence

The first reassessment run stopped on date three (41,806 input and
2,175 output tokens, no quality score). The editor said the handover
was no longer evidenced. The repair note had indeed changed, but a
separate intake receipt still recorded who delivered the equipment,
what came with it and when. It was in the same request. The controller
correctly declined to write again after a negative judgment.

Test whether arranging the same input by decision helps. Move the
current versions of the challenged tasks' citations to the end beside
their decision keys, marking which records have changed. Send each
original only once, including when two decisions share it. Ask for
the decision before editing the page. No change to the set of available
evidence or the success criteria. An unchanged document can be inadequate
or contradicted. Do not presume it proves anything. This tests a specific
position effect motivated by [Lost in the Middle](https://arxiv.org/abs/2307.03172).

The grouped attempt stopped before a changed citation arrived. Two
claims on the first date proposed the same action with an identical
title and a common source. One stated a condition and the other a
direct request. No task or page was installed. This cost 12,274 input
and 696 output tokens and had no quality score. For one further trial
give the editor a rule for choosing between claims about a single
action. Place the proposal only on the one that can establish the
assignment on its own. Keep the same rejection rules. Begin again
from empty state and report any failure.

The last inline attempt ended on date three, after 41,880 input and
2,319 output tokens. An addition reused a prior claim's ID. The draft
was rejected and has no quality score. Its proposed reassessment also
cited the later repair for a task about delivering the equipment. The
separate intake receipt was still available. In another decision the
editor marked a request for initials open even as the prose reported
the signature. Fixing just the duplicate identifier could have obscured
both substantive errors. Keep this editor out of normal maintenance.

### How much space do operation definitions take?

The six-date scripted commitments run with the shorter save and edit
instructions installed six drafts and nine task decisions. It sent
389 requests containing 18,275,592 bytes of tool definitions, including
316 offers of save and 100 of edit. With the earlier descriptions
those same offers would take another 1,171,776 bytes, about 6.0% of
the original definition volume. This estimate holds the menu and
number of requests fixed. The earlier run used 384 requests, so a
direct difference would confound the two. This is the serialized tool
interface in the controller, with no real model or token cache. The
requests do not establish whether a model understands the shorter
instructions as well. [Adaptive procedural knowledge](https://arxiv.org/abs/2606.12203)
motivates measuring the size of the text offered at each step.
