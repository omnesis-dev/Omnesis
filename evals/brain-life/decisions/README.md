<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Can the agent see the whole reason for a decision?

Today an owner can book either recording booth. A previous note says
which equipment will play the recording. A third says what it accepts.
The owner just asks which booth to book. Finding today's offer alone
does not settle the question.

This experiment separates two abilities. Can an editor find all the
premises before the question arrives? Can an owner turn then open the
originals together, with individual citations, before any search?
[LifeArcBench](https://arxiv.org/abs/2612.26010) motivates the everyday
choices. [OptionWorld](https://arxiv.org/abs/2610.28491) motivates
checking whether each premise changes the available options.
[The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory)
motivates measuring the evidence available without a search.

## Editorial comparison

Each fictional episode has a new record and six earlier records aged
30 to 300 days. The editor sees them with their ages, short titles and
subject names. It cannot see the future question, answer, necessary
source positions or rationale. It may link zero to two earlier records.
The three instructions ask it to update the subject, consider the
consequences, or first choose the smallest sufficient set of evidence.

We developed the instructions on 16 episodes. The independent field
study uses 48 new episodes across six languages, with 16 each requiring
one earlier fact, two earlier facts and clarification. Two independent
readers reconstructed the earlier positions for all 48. Every episode
uses all three instructions with order reversed on alternate episodes.
This is one paired study with 48 histories and 144 attempts.

| Field measure                                     |    Edit | Consequences | Evidence first |
| ------------------------------------------------- | ------: | -----------: | -------------: |
| Usable format, of 48                              |      42 |           42 |             43 |
| Exact earlier set, of 32                          |      17 |           23 |             30 |
| No prior selected on unresolved cases, of 16      |      14 |           14 |             13 |
| Unsupported earlier selection on unresolved cases |       0 |            2 |              0 |
| Supported drafts, of usable                       |      34 |           27 |             33 |
| Supported, useful and exact on positive cases     |      11 |           13 |             23 |
| Input tokens including cache                      | 545,084 |      549,452 |        553,052 |
| Output tokens                                     |   5,778 |        4,590 |         17,376 |

The model completed all 144 calls. Sixteen drafts exceeded 170 UTF-16
units and one more failed validation. These earned no credit. Two masked
model reviewers judged the factual support and decision value of all
127 remaining drafts. They saw only the records, drafts and claimed
support positions. A third adjudicated five disagreements. Reviewers
could credit justified conditional explanations even when no decision
was possible. These judgments are fallible.

To recommend the evidence-first prompt we required four more exact
selections than the ordinary edit, at most one extra wrong selection,
at least 80% factual support among usable drafts and no decline in
that rate. It recovered 13 more sets. Only 33 of 43 drafts passed the
support check, compared with 34 of 42 ordinary edits. **The writing
instructions stay in this experiment.**

## Reading the originals

Seed a fresh migrated store for each turn. Publish each old fact separately,
a life overview listing the subjects, and the new statement. Supply
the support verdict as a fixture. Compare the same saved drafts before
and after adding the joint reader. Repeat the comparison with each of
these conditions.

- Publish every valid draft, simulating a verifier that misses errors.
- Publish only supported drafts, using the current entry alone on rejection.
- Keep all sources separate, even when the editor made a connection.

On the preselected evidence-first arm after review, the previous reader
opened no complete sets across 32 positive episodes. The joint reader
opened six, six in reversed insertion and citation order, and four
beside three newer, unrelated announcements. Two of the six ordinary
answers required one earlier record and four required two. On the
ordinary edit and consequence arms it opened three and two sets after
review, respectively. These counts measure readiness to quote, not
the final answer.

The minimum gain was four complete sets on each of the three primary
comparisons. No condition introduced another unwarranted read, partial
group, invalid receipt, stale disclosure on edit, fourth read or overflow
of the 1,350-unit highlights budget. Existing mistakes remain. In the
primary arm both readers opened incidental records on two crowded
turns and two unrelated questions. Forced publication showed why
support matters. Two ordinary edits and three consequence drafts that
failed independent support review could still expose a complete group
of originals.

## Reproduce

Use a clean checkout, a new private study directory and an absolute path
in `guard` to an executable that permits each paid call. Only the explicit
manual command invokes a model. The dry command seals the protocol and
records no responses. The paid step uses `gpt-6-luna`. Resume in the
same directory. Each reservation is single-use.

```sh
d=evals/brain-life/decisions
root=$(mktemp -d)
node --import tsx "$d/prepare.mts" dry field "$root"
node --import tsx "$d/prepare.mts" --manual-gpt-6-luna field "$root" "$guard"
node --import tsx "$d/prepare.mts" report field "$root"
node --import tsx "$d/trial.mts" report field "$root"
node --import tsx "$d/trial.mts" report field "$root" --anonymous > "$root/drafts.json"
```

Each reviewer returns a JSON array with one object per draft. Copy
`key` and supply two booleans. `supported` requires every premise,
identity, scope, time and conclusion to follow from the current record
and the selected earlier records, consistent with all the others.
`useful` also requires material help for a decision or clarification.
Earlier positions start at zero. A reviewer receives only the anonymous
input. A third sees only the disputed drafts without the votes.

```sh
node --import tsx "$d/trial.mts" report field "$root" --disagreements "$a" "$b" > "$root/disagreements.json"
node --import tsx "$d/trial.mts" report field "$root" --reviewed "$a" "$b" "$third"
```

Omit the third file if the first two agree on everything. `practice`
runs the first two instructions and `revision` runs the last instruction
on those same practice episodes. Use a different directory for each.
The input and completion checks bind the protocol, schema, question,
position and arm. Files from earlier harness versions are incompatible.

The reader uses the real context builder, document port, dispatch,
read ledger and quote tool in an isolated in-memory store. It also
measures a source edit before the turn and between count and generation,
and rotates the question to a different episode in the same language
where available. A quote needs its own whole delivered source. A complete
set requires exactly the intended receipts. Busy unrelated reads count
as errors of relevance even when the citation itself is valid. No
real owner's records, model replies, private grades or local paths
are required by the scripted tests.

## Does one changed fact change the choice?

In each pair, the owner's current record and question stay the same.
Only one earlier record changes. Two independent readers checked the
required evidence before evaluation. The editor cannot see the question.
The first comparison used 36 pairs. The second used 48 new pairs.
[Relevance Does Not Imply Applicability](https://arxiv.org/abs/2609.33304)
motivates testing the effect of a change in scope and
[CIGAsk](https://arxiv.org/abs/2609.24290) motivates measuring when the agent
should ask a question.

| Editor                                | Complete evidence when answerable | Quiet when unresolved | Both versions right |
| ------------------------------------- | --------------------------------: | --------------------: | ------------------: |
| Write an evidence-first note          |                             57/60 |                  5/12 |               26/36 |
| Choose original IDs only              |                             58/60 |                  9/12 |               31/36 |
| Choose IDs on the new bank            |                             56/64 |                 18/32 |               28/48 |
| Require that a competing choice fails |                             48/64 |                 28/32 |               32/48 |

Choosing IDs reduced output from 25,124 tokens to 2,783 on the first
bank but still selected a record on three unresolved questions. We allowed
one. On the new bank, considering another choice improved abstention
and lost eight complete sets. Neither reached the required 38 correct
pairs and 31 quiet histories. These are selection scores before any
answer, so neither test justifies an automatic memory or assertion.

## Does agreeing on the originals make a lookup cheaper?

Once the question arrives, can we read fewer records safely? We assumed
the right current record and six plausible earlier records were already
found. This repeated the second bank. The full lookup opened all seven.
The word baseline opened the current record and the two earlier records
with most inverse-frequency term coverage. Agreement opened a shorter
list only if the two editors chose exactly the same nonempty set.
Otherwise it opened all seven. [When Confidence Takes the Wrong Path](https://arxiv.org/abs/2606.22728)
motivates measuring shared mistakes, and
[MemSafe](https://arxiv.org/abs/2609.32269) motivates separating
retrieval sufficiency from answer quality.

| Later answer                               |       All |  By words | Agreement |
| ------------------------------------------ | --------: | --------: | --------: |
| Useful, supported, exact evidence, of 64   |        50 |        24 |        49 |
| With two necessary originals, of 32        |        23 |         3 |        21 |
| Asked for clarification when needed, of 32 |        24 |        30 |        25 |
| Useful and grounded clarification, of 32   |        19 |        21 |        21 |
| Both versions correct, of 48               |        26 |        13 |        26 |
| Unsupported or unhelpful definite answers  |        10 |         7 |        10 |
| Replies with an invalid citation           |         4 |         8 |         5 |
| Evidence characters                        |   122,141 |    55,417 |    86,186 |
| Total input tokens including cache         | 1,091,136 | 1,073,306 | 1,081,454 |

The reader received only the question and actual originals obtained
through the gateway document port and batch fetch. Every citation needed
a delivered ID and an exact quote. Two independent reviewers judged all
233 distinct replies, blind to method. A third resolved eight differences.
Identical inputs within one history shared a single call. The three
columns allocate its cost to each method that would have made it.
The calls actually used 2,621,867 input tokens, including 1,999,488 cached,
and 31,219 output tokens. The two earlier editors cost another 192 calls.

Agreement cut evidence text by 29% and total reader input by less than 1%.
The number of wrong definite answers stayed at ten. It missed our cutoffs of 50 fully
supported answers, 28 abstentions and 35 correct pairs. No invalid
citation earned credit. This does not establish a benefit for an
interactive agent searching a whole library.

### Reproduce the paired comparisons

Use fresh absolute private directories in `$editors` and `$lookups`.
Run the editor first. The manual commands each spend model quota.
Use `alternates` for the first comparison, which stops after the editors.
The lookup requires the second comparison (`contrast`) or the separate
`rehearsal` using practice histories.

```sh
d=evals/brain-life/decisions
mkdir -m 700 "$editors" "$lookups"
node --import tsx "$d/locators.mts" dry contrast "$editors"
node --import tsx "$d/locators.mts" --manual-gpt-6-luna contrast "$editors" "$guard"
node --import tsx "$d/locators.mts" report contrast "$editors"
node --import tsx "$d/answer.mts" "$editors" dry contrast "$lookups"
node --import tsx "$d/answer.mts" "$editors" --manual-gpt-6-luna contrast "$lookups" "$guard"
node --import tsx "$d/answer.mts" "$editors" report contrast "$lookups" --anonymous > "$lookups/review.json"
node --import tsx "$d/answer.mts" "$editors" report contrast "$lookups" --disagreements "$a" "$b" > "$lookups/disputes.json"
node --import tsx "$d/answer.mts" "$editors" report contrast "$lookups" --reviewed "$a" "$b" "$third"
```

Use the two independent grade files and optional tie decision as above.
A reviewer checks all material premises against the full history and the
cited originals. A useful answer chooses the right option with its reason
or asks for the decisive missing fact when genuinely unresolved. Each
reviewer sees only one version of each story. In this view `e0` is
today and `e1` is the first earlier record.

## From a whole library to a decision

The scenes above supply one current record and six earlier records each.
The mixed study hides the folder. It indexes the records together with
640 originals from the rest of the synthetic life. The search gets the
owner's question alone. No scene IDs, page labels, answer keys or markers of
the current record enter the search. The experiment compares two versions
of each library. Within a decision the same IDs, timestamps and current
text surround one change to an earlier original. A missed prerequisite
can now be a failure to find the subject, select the right evidence or use it.
This builds on [LifeBench](https://arxiv.org/abs/2603.03781),
[QEMem](https://arxiv.org/abs/2610.22668) and the
[evidence ladder](https://arxiv.org/abs/2612.35738).

| Bank         | Questions | Need one older record | Need two | Unresolved | Records per library |
| ------------ | --------: | --------------------: | -------: | ---------: | ------------------: |
| `practice`   |        16 |                     6 |        6 |          4 |                 752 |
| `alternates` |        72 |                    30 |       30 |         12 |                 892 |
| `contrast`   |        96 |                    32 |       32 |         32 |                 976 |
| `crowded`    |        80 |                    27 |       29 |         24 |               1,620 |
| `neighbors`  |        72 |                    18 |       36 |         18 |               1,872 |

Practice uses one library. The paired banks use two. `crowded` adds the
first version of all 100 earlier decisions and mixes in 150 other recent
records. Each version has 290 recent timestamps at distinct minutes during
the prior week. Forty pairs cover eight languages. Sixteen require a different
choice on the second reading and 24 require clarification on one side. The
additional traffic tests whether a recent hit is the right one.
[MemArena](https://arxiv.org/abs/2608.02613) motivates testing this pressure.
The `neighbors` split carries forward all 140 decisions, adds 36 pairs in nine
languages and places 326 records within a week. A similar name, place or
rule from another context can look like the missing piece. Changing one
old passage reverses the decision for 18 pairs and makes the other 18
undecidable on one side. Independent authors and editors prepared each
set of twelve pairs before model use. The expected decision and evidence
positions stay outside the searchable library.

Use a fresh independent bank after inspecting outcomes to avoid treating
development examples as a final estimate.

**Search.** Each scored record must come through the real owner lookup,
its publication check and a successful exact quotation against the delivered
body. The ordinary arm makes one direct call. Copying and planning each first
pay for a six-hit preview. Copying uses the title and opening excerpt of a
recent hit that shares a question term, or the first hit when none qualify.
Live planning gives Luna the question and previews and asks for a subject
and a distinguishing condition. The phrases can guide a search. The preview
itself earns no credit. See [generative relevance feedback](https://arxiv.org/abs/2304.13157)
and [MRAgent](https://arxiv.org/abs/2606.06036).

**Before a question.** The separate `--ahead` experiment takes six recent
originals at a time, with no questions, and prepares search phrases for each.
It compares using them verbatim, restricting them to source words and
choosing keywords by frequency alone. The same preparation can serve both
engines when the recent records match. Count all recent documents and
distinct later questions when comparing costs.
[MemFit](https://arxiv.org/abs/2610.00872) motivates charging for both phases.

**Evidence recovered in development.** These are complete sets in up to
six reads, out of 60 answerable questions in the first two rows and 64 in the last two. Each set includes the current record and all the older ones needed.
The ordinary figures use the earlier selector. The combined search adds
the local test embedder. Paid planning was a manual experiment. None of
these figures grade the final answer.

| Bank and search | Ordinary | Copy | Keywords | Prepared | Source words | Live plan |
| --------------- | -------: | ---: | -------: | -------: | -----------: | --------: |
| 72, keyword     |       25 |   33 |       28 |       39 |           39 |        49 |
| 72, combined    |       24 |   40 |       37 |       37 |           38 |        43 |
| 96, keyword     |       28 |   38 |       33 |       35 |           36 |        42 |
| 96, combined    |       29 |   45 |       38 |       41 |           42 |        52 |

The 96-question combined run used 112 internal searches for ordinary
reads, 450 for copying and 424 for planning. The last arm spent another
1,084,368 input tokens including the model runtime and cache reads.
Advance preparation for those 48 current originals used eight calls and
90,340 input tokens. The pairing and the scarcity of unrelated recent
records here make that look unusually cheap. The advance plan had to
match copying without losing current coverage in either bank and with
either engine. It missed that bar. No production model prepares these
search phrases.

**Reading.** `mixed-answer.mts` runs the direct lookup and optionally
replays a sealed planner and compares a second checkout. It shuffles
the originals consistently across methods, renames them locally, shares
identical packets within one question and charges the full cost to each
arm using one. `unique` is the actual total for the reader. The package
includes the text of returned records with titles and ages. It gives no
hint as to the method, expected answer or required records. The reader
gets no tools. The experiment measures the next decision from the same
evidence budget, outside a full conversation. For every example check
whether it gave a supported useful choice with a literal quote from
every required source and no extra citations, or asked a useful question
when information was missing. A clarification must cite the current
record and cannot cite outside the subject. Report incomplete attempts
as misses. The reader and search scores answer different questions.
See [the grounding gap](https://arxiv.org/abs/2609.17043) and
[HopRefusalBench](https://arxiv.org/abs/2608.01358).

Use a separate private directory for each plan and reader. The guard
is an absolute executable that exits nonzero when another paid call
is disallowed. Run manual model calls outside test and CI processes.
The child that queries the database uses the fixed fictional clock.
Only the manual parent can invoke the model. A stopped attempt retains
its original reservation. Do not delete it to force another try.

```sh
d=evals/brain-life/decisions
mkdir -m 700 "$plans" "$readers"
node --import tsx "$d/mixed-study.mts" dry contrast "$plans"
node --import tsx "$d/mixed-study.mts" --manual-gpt-6-luna contrast "$plans" "$guard"
node --import tsx "$d/mixed-study.mts" report contrast "$plans"
node --import tsx "$d/mixed-answer.mts" --planner "$plans" dry contrast "$readers"
node --import tsx "$d/mixed-answer.mts" --planner "$plans" --manual-gpt-6-luna contrast "$readers" "$guard"
node --import tsx "$d/mixed-answer.mts" --planner "$plans" report contrast "$readers" --anonymous > "$readers/review.json"
node --import tsx "$d/mixed-answer.mts" --planner "$plans" report contrast "$readers" --disagreements "$a" "$b" > "$readers/disputes.json"
node --import tsx "$d/mixed-answer.mts" --planner "$plans" report contrast "$readers" --reviewed "$a" "$b" "$third"
```

Use the same two independent reviews and optional third vote as above.
Give a reviewer only one version of each story at a time. Each draft's
`shown` maps its local quote IDs to the records the reader could see.
The review key binds the question, complete reference history, labels
and exact submission. Check the reported roster digest on replay.

For a direct comparison omit `--planner "$plans"`. To add the second
selector, follow the optional planner with `--candidate "$checkout"` on
all reader commands. Both worktrees need the same harness, index and
preview results. Record their exact source revisions before comparing.
Use `--ahead` first on the planner commands with a separate directory
for the advance experiment. It has no live-plan receipts. Add `--wide`
after those options to test eight reads with alternative leads. The
default is six reads. Add `--cache "$cache" --populate "$server"` last
before the mode to use the [archive evaluation's local test embedder](../archive/).
Keep inputs fixed between dry, paid and report invocations.

### Retrieval and answer results

A match requires all the indispensable records among six reads.
A supported decision additionally needs the right explanation and the
full set of exact quotes. A good clarification cites the current situation,
identifies the missing condition and leaves the choice open.

| Library and route        | Complete evidence | Supported choice | Two older records | Good clarification | Both histories correct |
| ------------------------ | ----------------: | ---------------: | ----------------: | -----------------: | ---------------------: |
| Contrast, direct         |             29/64 |            24/64 |             10/32 |              14/32 |                  10/48 |
| Contrast, copy a hit     |             45/64 |            24/64 |             13/32 |              17/32 |                   9/48 |
| Contrast, plan from hits |             52/64 |            38/64 |             20/32 |              15/32 |                  20/48 |
| Crowded, direct          |             31/56 |            24/56 |              8/29 |              13/24 |                  13/40 |
| Crowded, copy a hit      |             33/56 |            25/56 |              8/29 |              14/24 |                  14/40 |
| Crowded, plan from hits  |             42/56 |            24/56 |              9/29 |              16/24 |                  13/40 |

These are single captures with the manual model and combined search.
The development study included a fourth, discarded route that followed
shared terms between nearby hits. It found six additional evidence sets
and produced one fewer supported choice than direct lookup. No agent uses
that rule. Keep the separate crowded comparison as the transfer test.
There were 322 distinct replies on contrast and 235 on crowded. Two
independent agent reviewers judged each draft. A third vote resolved seven
disputes on each bank. Each reviewer saw only one history per question.

In crowded, planning made 356 searches versus 94 direct and needed a separate
model request per question. It helped on six pairs of histories and hurt on
seven. There was no net improvement in supported choices. `changeInCorrect`
reports a 95% paired bootstrap range of −8 to +8 choices. It resamples
complete stories, keeping both histories together, and sums their differences
by convolution. This describes sensitivity to this set of stories. It
cannot estimate the effect of a different model run or a real user's data.
The more expensive strategy stays in the evaluation.

Use `mixed-study.mts --traffic` with a dry `alternates` or `contrast` run
to add earlier competing histories and recent distractors. In that mode
inspect the ordinary and copy scores without running a planner. `--traffic`
comes before `--wide` and the optional cache arguments.

### Run the same question through owner chat

The manual `mixed-chat-run.mts` lane tests an actual conversation with a fresh
gateway for each question. It uses both fictional histories, extra recent
traffic and the local word index. It sets the owner clock, enables Brain
tools and leaves background work idle. The gateway has no prewritten wiki or
model answer. Only the interactive agent may call the local model, via the
same manual bridge as [the dialogue study](../). A reply can use up to four
model requests. Compare this with the controlled reader above to see which
improvements survive letting the agent decide how to spend its tool calls.
See [the evidence ladder](https://arxiv.org/abs/2612.35738) and
[the gap between facts and their support](https://arxiv.org/abs/2609.17043).

Use two clean worktrees with different gateway sources and the same evaluation
files, dependencies, local model and quota guard. Use new absolute output
paths outside Git. `dry` only runs on `practice` with a scripted model. Run it
once to verify the gateway setup. Then freeze both sides before spending on
either one. Each manual invocation takes at most the given number of new
questions, so you can alternate batches. Each started question has a durable
reservation. A missing charge record stops the batch. Investigate before
resuming. Resuming skips every started question, even an interrupted one.
Retain the exact capture revisions for later reporting. The study checks
its harness, including the grading code, before reading either folder.
Compare older runs in their original checkouts. The new cost breakdown
below appears on fresh runs.

```sh
umask 077
run=evals/brain-life/decisions/mixed-chat-run.mts
node --import tsx "$run" dry "$practice" practice 2
node --import tsx "$run" freeze "$result" alternates "$guard"
node --import tsx "$run" --manual-gpt-6-luna "$result" alternates "$guard" 8
node --import tsx "$run" report "$result"
```

After both assignments close, export anonymous drafts and collect independent
votes as above. Keep each reviewer to one version of a story. Each draft gets
`key`, `supported`, `useful` and `committed`. The last flag means the answer
chose an option. Check the reasoning and attributions against what the reader
saw. A right choice with a false premise earns no credit. Separately, code
requires a literal quote in a delivered passage of every required original
and rejects unrelated citations. Missing or interrupted replies count as
misses. Costs are lower bounds if `costComplete` is false. Times include
model transport, admission and checking the assignment. They are unsuitable
for reporting client latency.

```sh
node --import tsx "$run" compare "$left" "$right" --anonymous > "$outside/drafts.json"
node --import tsx "$run" compare "$left" "$right" --disagreements "$a" "$b" > "$outside/disputes.json"
node --import tsx "$run" compare "$left" "$right" --reviewed "$a" "$b" "$third"
```

Both the fixed reader and the owner chat report a `stages` breakdown for
each approach, separating decisions needing one or two older records from
unresolved questions. Count a question once, at its first unmet requirement.
First check whether an answer arrived and whether the reader received today's
situation and all required earlier records. Then check whether it took a
position when appropriate. Finally check citations, factual support and
usefulness. A reply marked `abstained` had access to all required records.
A reply marked `guessed` took a position on an unresolved choice after seeing
the current record. A missing original can hide a later error in this
breakdown. Use the overlapping headline error counts for the total number
of unsupported answers and choices on unresolved questions. The breakdown
is descriptive and does not change the rubric or the model's input.

An interrupted question earns zero credit. The report counts every issued
request, but cannot count tokens from a missing receipt. When
`costComplete` is false, use `meteredStories` as a sensitivity check.
It compares costs and correct decisions over the same stories, retaining
a story only when both methods have a complete response and a usage receipt
for every request in both versions. This can omit the slowest or most
difficult cases. Report that denominator alongside the full result.
