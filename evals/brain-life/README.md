# A decade with Sacha Bellamy

This is an offline extension of the [fictional household](../universes/sacha-bellamy/README.md). It asks whether a later record reaches the right page and whether a reader can reconstruct a decision when similar but irrelevant evidence is present. A second suite starts with just a question. All runs use invented data. The optional gateway adapter boots an isolated test instance.

The [first-turn awareness experiments](awareness/README.md) measure what the owner agent sees before any lookup, what short highlights omit and whether the agent can reach the proof with one read. They use separate development questions.

The [repeat search benchmark](companions/README.md) compares first reads, later lookups and the final citations. A saved follow-up helped scripted searches on two indexes. It missed the first search in 100 owner chats, so only the benchmark keeps that experiment.

The [route study](pockets/README.md) and [passage study](sections/README.md) measure which original evidence actually arrives. The [drafting study](stages/README.md) checks both the state of an event and the detail that makes the answer useful. The [proactive comparison](noticing/README.md) tests whether a new arrival makes an earlier record important, including similar situations where the right response is silence. These are additional diagnostics. None changes the original score denominator.

## Reproduce

Run from the repository root with the workspace dependencies installed. Use a new private scratch directory outside the repository. The dry command performs the full simulation, storage and scripted rubric checks. It does not start Codex.

```sh
scratch="$(mktemp -d)"
npx tsx evals/brain-life/run.mts dry "$scratch" one
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-life.test.mjs
```

The paid lane is a separate, explicit developer action requiring a locally authenticated Codex CLI with access to the configured model. It sends the **fictional evidence packets** to the selected provider. Keep credentials, CLI event logs and raw answers out of Git. No CI or Vitest command invokes it.

```sh
npx tsx evals/brain-life/run.mts live "$scratch" one
# After revising the system, retain the scratch directory and the same corpus.
npx tsx evals/brain-life/run.mts dry "$scratch" two
npx tsx evals/brain-life/run.mts live "$scratch" two
```

Each seeded pass invokes Codex once in an ephemeral read-only session with user configuration, shell, plugins, apps, web search and hooks disabled. Each directory accepts one live attempt. Pass two requires a first result, an identical corpus digest and a different input digest. To score an existing output again on the matching checkout, use `rescore` instead of `live`. Never delete an attempt marker to retry an expensive pass.

### Replaying the opening context

Run the offline calendar, arrival and memory journeys from the repository root.
These checks use scripted decisions and local fixtures. They require no chat model.

The `omnesis-evals` project runs the offline unit tests under `evals/` and
typechecks Brain Life. The affected plan selects it for edits to the agent,
gateway or evaluations. The opening studies check the text admitted for
generation. Visible page links count toward the prompt size. The separate
list of page IDs used for rechecks adds no prompt bytes. A change to the
gateway code that supplies the context changes the capture fingerprint
for live dialogue runs.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-
npx tsc --project evals/brain-life/tsconfig.json --noEmit
NODE_ENV=test node --import tsx evals/brain-life/awareness/arrival-replay.mts
```

The last command replays twelve snapshots. It checks that every original opened
from the highlights has a matching citation receipt at the expected revision.
Proposed records, opened records and facts covered are separate counts.

### Archived experiment patches

The optional patches change earlier implementations. Several touch code that
has since moved. For a historical comparison, start with the same clean base
for both conditions. Each row below identifies a tree on which the listed
patches apply. Paths are relative to `evals/brain-life/`. Use the study's
commands for inputs and scoring. The table records patch compatibility only.

If the revisions are missing from your clone, fetch the original branch history
from the public repository first. A squash merge preserves the combined change
but leaves the earlier study revisions out of the main branch.

```sh
git fetch origin refs/pull/2343/head:refs/remotes/origin/brain-study-history
```

| Study                                                     | Revision    | Patch order                                                                                                                                   |
| --------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [Follow-up lookup](companions/)                           | `e59703483` | `companions/follow-up.patch`                                                                                                                  |
| [Noticing](noticing/)                                     | `d6e7f118d` | `noticing/reference-control.patch` alone                                                                                                      |
| Noticing                                                  | `fbc0cc06d` | `noticing/optional.patch` alone                                                                                                               |
| Noticing                                                  | `896d4286c` | `noticing/conditional.patch` alone                                                                                                            |
| [Automatic originals](pockets/) and [passages](sections/) | `fb0cd8272` | Start with `pockets/automatic.patch`, then add `sections/passages.patch` and finally `sections/reach.patch` for the corresponding conditions. |
| [Page links](sections/FOCUS.md)                           | `5130fe6a7` | In `sections/` apply `link-broad.patch`, `link-narrow.patch`, then `link-contrast.patch` with `--unidiff-zero`.                               |
| [Reading originals](sections/ORIGINALS.md)                | `352d6b1fa` | In `sections/` apply `baseline.patch`, then `wording.patch` with `--unidiff-zero`.                                                            |
| [Growing libraries](route-growth/)                        | `d211bd28a` | In `route-growth/` apply only one of `distinct.patch`, `overlap.patch`, `kana.patch`, `narrow.patch` or `voting.patch` with `--unidiff-zero`. |
| [Shared names](referents/)                                | `7498c16c9` | Bring in the study directory as shown below. Apply only one of `phrase.patch`, `designation.patch`, `dated.patch` or `earlier.patch`.         |

The shared names study landed alongside changes to the reader it evaluated.
Keep the preceding reader intact by copying the study and its two evaluation
helpers into a fresh worktree. The turn helper passes the experimental labels
and comparison time to the reader. The manual helper prepares separate inputs.
This example checks the patch without applying it or calling a model.

```sh
git worktree add --detach ../brain-names-replay 7498c16c9
cd ../brain-names-replay
scripts/setup-worktree.sh
git archive d6e7f118d evals/brain-life/referents \
  evals/brain-life/manual-replay.mts evals/brain-life/passages/turn.mts | tar -x
git apply --check evals/brain-life/referents/dated.patch
```

## What is in the corpus

- 24,326 native fixture rows from the original universe. The loader takes outer arrays from source JSON, preserving nested records and skipping template clocks. This count differs from normalized gateway documents. All 16 original scenarios receive an evidence identifier lookup check. Some analytic or binary references have no matching literal ID in the text index.
- 160 new episodes across 28 recurring storylines, each with a question, four individually written records, three evidence anchors and a disposition. That is ten times the original 16 scenarios in new cases alone. A photographer changes the opening image after a binding test. A walking group reroutes a lantern walk around a tidal hazard. A borrowed viewing hood is identified by the punch mark in its hinge. Related stories recur across the three collections.
- 347,462 simulated wearable intervals and 2,130 charging events from 1 September 2016 through 2 October 2026. Weather affects commuting, training affects recovery, and charging and outages interrupt the series. This counterfactual stream is independent of the original health data. Combining the two as evidence for one activity would be incorrect.
- In total the projection contains 374,558 rows. Most are measurements. The 640 authored narrative records and the procedural history are counted separately. The daily summaries are an oracle outside the search index.

## Evaluation boundary

1. Materialize an in-memory SQLite index. Replay the new documents in time order with overlapping stories. Seed each initial question through the production knowledge writer without verified authority. The benchmark supplies the subject and identity. It does not evaluate page creation or discovery of the initial question.
2. Run the production cue builder, generation-checked publication and matcher on the subsequent 480 arrivals. Two per case are relevant and one is a deliberately similar negative. Report candidates separately from mandatory review targets. Short titles, dropped reference codes and delayed outcomes stress different decisions.
3. Compare literal reference lookup in FTS5 with the union of lookup and routed candidates. The packet always contains the initial record and the negative as controls. The benchmark assumes all these sources are admitted for inspection. Weak candidates can be skipped in a live installation. Packets contain no answer key. Evidence labels are local and ordered by a content digest.
4. Ask one model turn to select the earlier state, an independent premise and the latest state, quote each, write a brief summary and choose keep, replace, close or investigate. Score the action against the authored disposition when all premises are available, otherwise require investigation. Also report that action conditional on complete retrieval.
5. Check that quotes occur in their cited document, that they come from the expected document and that they cover each exact anchor after case and whitespace normalization. Missing quotes, wrong sources, distractors and unsupported quotes have separate meanings. The strict count requires a correct disposition, all three anchors and a successful unverified save. A different valid wording can lose an anchor. An excerpt can match while the summary draws a bad inference.
6. Attempt a real second wiki revision for concise outputs with three correctly attributed quotes. The production writer must keep it unverified. This is a persistence probe, not an entailment verdict. The non-model controls separately reconstruct monthly aggregates and check native travel, calendar, exercise and financial evidence.

The evaluation measures retrieval and bounded synthesis. It does not simulate autonomous model turns for every row, run a live connector, test model tool selection or establish a production error rate. The [Brain Bench](../../packages/collector/src/e2e/brain-bench/README.md) covers the real gateway, scheduling, model tool calls, gates and cascades with deterministic substitutes. One paired run on the same authored cases gives a debugging signal. It is not a held-out quality estimate.

## Paired outcome

The [case ledger](results.json) contains the corpus and packet hashes, usage, component counts and every paired outcome. Regenerate with `npx tsx evals/brain-life/compare.mts "$scratch"`. The first pass used the routing strategy in commit `89a997dfa`. The second added a unique-code lookup and advisory matching for a state-bearing reply without the original code. The model instruction, episode order, scorer and corpus stayed fixed. The router's new mandatory/advisory split is reported only for pass two. In the first version all matches were mandatory.

| Measure                                                  |  First | Revised |
| -------------------------------------------------------- | -----: | ------: |
| Relevant inbound records found of 320                    |    286 |     317 |
| Mandatory matches on those records                       |    286 |     288 |
| Distractors suggested of 160                             |      0 |      62 |
| Mandatory matches on distractors                         |      0 |       0 |
| Complete packets of 160                                  |    128 |     157 |
| Three correct citations and a concise unverified save    |    127 |     156 |
| Appropriate investigation on incomplete packets          |  28/32 |     2/3 |
| Disposition correct for available evidence               |    150 |     149 |
| All three exact anchors and correct disposition and save |    101 |     124 |
| Input plus output tokens                                 | 70,591 |  72,996 |
| Tokens per strict success, rounded                       |    699 |     589 |

All 171 procedural controls passed. Both passes returned all 160 answers. The first had 450 grounded excerpts, the second 478. Zero invented quotations does not rule out unsupported inferences. Three cases still lacked a premise in the second pass. In MILE718 the model chose keep without the latest evidence. Classification remains difficult even with full evidence. In FERN810 a filing was complete while a later review remained open.

The broad match traded precision for recall. It surfaced 29 additional needed records alongside 62 nonbinding distractors, about one relevant suggestion in three. The controls already include each distractor, so the model token comparison does not price all of this extra noise in an uncontrolled inbox. On the 128 jointly complete cases, correct citations held at 127, correct dispositions moved from 122 to 120 and strict successes from 101 to 100. The evidence supports better coverage, not better reasoning on the same evidence. The two turns used 143,587 tokens in total. No separate model judge was used.

The compact listing of the same 160 initial pages used 25,957 UTF-8 JSON bytes compared with 104,333 for full rows. The new index had 2,925 cue rows. This measures payload size, not storage savings or end-to-end latency.

## Finding a recent connection

The default owner recall tool gets six reads. A relevant result can arrive too low in that list even when search found it. We checked one additional choice among up to sixteen candidates. It needs a shared question term and two locally uncommon words outside the question in the same recent result. The first three selections stay fixed. This tests a small, deterministic version of the link-selection problem in [BridgeRAG](https://arxiv.org/abs/2604.03384), [Grounded-Bridge Reranking](https://arxiv.org/abs/2612.06892) and [SPRIG](https://arxiv.org/abs/2602.23372).

In development, run `cold.mts` below on each of `dev`, `stream-dev`, `stream-transfer-dev` and `stream-pressure-dev` with `records 6`. Compare the `recall.json` packets on a fixed corpus, with the same saved search phrases on both versions or none on both. Keep the repaired replay graph on both sides. Check candidate coverage, all required documents within the first six, reads and text volume separately. The raw question arm and the arm with planned searches reuse the same 301 questions (275 answerable and 26 with missing evidence).

| Search input               | Complete candidates | Complete six-read selections before → after | Required passages selected before → after | Reads on either version |
| -------------------------- | ------------------: | ------------------------------------------: | ----------------------------------------: | ----------------------: |
| Question only              |           150 / 275 |                                   110 → 114 |                          426 → 434 of 686 |                   1,775 |
| Question and saved phrases |           176 / 275 |                                   131 → 135 |                          470 → 474 of 686 |                   1,778 |

Together the recency rule, multilingual month matching and protection of exact references changed 62 of 602 selections across these two replays. Twelve required documents entered and none left. Two selections changed among the first three reads. The recency rule alone can change only a later slot. Returned text fell from 1,334,306 to 1,320,125 characters. A less conservative variant displaced three needed records. Treating every named month as a cutoff across the entire ranking cost four. The new step requires the incoming record to match a named event’s month or weekday and skips explicit dates. Calendar labels cannot serve as the two distinctive clues. When three searches already agree, the separate tie breaker rules out conflicting labels but still considers undated replies. Requiring them to repeat every label dropped two complete answers. These questions informed the rule. The retrieval test uses a small lexical index, a frozen clock and synthetic documents. It measures which originals the reader could see. It cannot establish whether a model will answer accurately or whether a record supersedes another one.

Replaying [captured opening searches](captured-recall.md) had a different outcome. Across 159 earlier development requests from the 100-question chat run and two 32-opening runs, selection stayed identical on both the startup and rebuilt indexes. These include 41 survey requests, which never ask for immediate reads. The remaining 118 include older events. No general improvement on those model requests was observed.

## Unseeded questions

The question suite includes 128 questions about the original and expanded records. A second set adds 232 individually written records across 16 overlapping stories with 120 questions at successive points in time. The development splits contain 100 and 87 questions. Reserve the other 28 and 33 for independent evaluation. The splits have disjoint required records within each suite. Do not inspect held-out questions to design search rules.

An item can require multiple specific records, conditional reasoning, two distinct identities, the state of an earlier plan or an explicit admission of missing information. There are 539 literal evidence anchors across the two suites. The dated suite only adds a document when it arrives and removes it at deletion, even for a question about the past. Future documents cannot influence the term frequencies used to rank earlier searches. The original time on a delayed document stays intact.

The transfer challenge continues this history with 120 originals in five new stories, 75 more questions and 195 additional literal anchors. Across all three question sets this gives 323 questions and 734 anchors. Later questions revisit earlier decisions, often after an unrelated delay or a reversal. The development split introduces 96 records, 60 questions, 54 answerable requests and 155 anchors. An entire 24-record story remains sealed for the 15 transfer holdouts. The split uses document membership so even an uncited distraction in that story stays out of the development index. Earlier stream records continue to compete for rank.

A fourth suite adds 96 records and 36 pairs of questions. Each pair asks for the same fact neutrally and with a plausible misleading premise. The development timeline has 72 records and 27 pairs. The other story and its nine pairs stay out of development. This brings the four suites to 395 questions, counting both forms of each pair. The earlier 160 seeded episodes are separate.

A fifth suite, `stream-longitudinal-holdout`, adds 100 sealed questions
against 152 new originals spanning almost eight years. It includes 278
literal evidence spans. There are 86 questions requiring multiple originals,
64 crossing channels, 44 crossing calendar years and 23 connecting separate
episodes. Some questions recur at a different cutoff. Delayed arrivals and
withdrawals change which answers are defensible. The timeline includes
earlier development records as competition. Across all five suites there are
495 questions, of which 301 are for development and 194 reserved for evaluation.
Count the seeded episodes separately.

Use a fresh session per question for all held-out stages, including grading.
Use the same isolation for new dated grades. On dated runs pass the collected
`after-selection.json` as the follow-up file even without a survey. Its
digest binds the search phrases to the exact first read, question and time.
A recorded model failure on an isolated reader or grader counts as missing
or ungraded when the attempt, terminal receipt and CLI events agree. An
ambiguous exit, an incomplete reservation or a changed receipt stops collection.
A subset such as `gaps.json` is a diagnostic. Evaluate both arms on the full
assignment, including missing and ungraded attempts.

### Run without a model

```sh
scratch="$(mktemp -d)"
npx tsx evals/brain-life/cold.mts "$scratch/basic" dev - records 6
npx tsx evals/brain-life/cold.mts "$scratch/history" stream-dev - records 6
npx tsx evals/brain-life/cold.mts "$scratch/transfer" stream-transfer-dev - records 6
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-transfer.test.mjs
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-cold.test.mjs evals/universes/sacha-bellamy/_build/memory-stream.test.mjs
```

Each run produces `direct.json` and `recall.json`. Keep these private scratch files out of Git. Direct search makes a single request with the original question. Recall calls the actual owner tool, optionally using planned phrases. Both open the resulting documents through the production batch reader with a maximum of 2,048 characters per document. The harness checks the returned span and version against the citation receipt. A candidate in the search results, a selected document and a visible answer-bearing passage are separate measurements. Search and read times exclude model calls, ingestion and the time to open the index.

- `records` runs SQLite full-text search over original and narrative records. Its input is 24,966 records for the static suite. The timeline uses dated native records plus the evolving stories.
- `fts` adds raw wearable readings and other high-volume events to the static suite.
- `gateway` ingests a fixed sample of 3,000 static documents through a fresh local test gateway, then uses its search pipeline and keyword index. Sampling keeps individually authored cases and low-volume channels, then fills the remainder by stable hash. It never looks at the questions. Raw documents for this adapter are from the same local fixture projection as the other arms.
- `hybrid` additionally requires the pinned local test embedder started with `scripts/test-embedder.sh` and an explicit loopback `OMNESIS_TEST_EMBEDDER_PORT`. Both the vector graph and keyword index must cover every chunk. The adapter fails if a search falls back to one lane.

### Optional model stages

The `plan` stage receives just questions. The `follow` stage sees first-pass evidence and can ask for up to two searches. The `answer` stage sees the question, a cutoff if present, and records labelled A through H. Only the separate `grade` stage receives the references. Each live invocation below spends model capacity. Use `dry` first, changing only the mode to `live` for the paid attempt.

```sh
npx tsx evals/brain-life/cold-model.mts dry plan "$scratch/plan" dev
# After the corresponding live run
npx tsx evals/brain-life/cold.mts "$scratch/questions" dev "$scratch/plan/plan.json" records 6
packet="$scratch/questions/recall.json"
npx tsx evals/brain-life/cold-model.mts dry follow "$scratch/follow" "$packet"
# Optional second round, capped at eight distinct reads in total
npx tsx evals/brain-life/cold.mts "$scratch/more" dev "$scratch/plan/plan.json" records 6 "$scratch/follow/plan.json"
npx tsx evals/brain-life/cold-model.mts dry answer "$scratch/answer" "$packet"
npx tsx evals/brain-life/cold-model.mts dry grade "$scratch/grade" "$packet" "$scratch/answer/answer.json"
```

To compare direct selection with model selection, use the same search phrases, engine, history and read budget on both runs. The `select` prompt contains only the question, cutoff and short hits labelled A through X. It never sees the first reader's full documents, their IDs or expected answers. The second run opens the chosen originals and fails if the ordered previews changed. The preview stage adds one model turn and its input cost per question. Keep that cost separate from document reads.

```sh
npx tsx evals/brain-life/cold.mts "$scratch/list" stream-transfer-dev "$scratch/plan/plan.json" gateway 6 survey on
list="$scratch/list/recall.json"
npx tsx evals/brain-life/cold-model.mts dry select "$scratch/picks/$id" "$list" "$id"
# After one live selection per question
npx tsx evals/brain-life/cold-model.mts collect select "$scratch/picks" "$list"
npx tsx evals/brain-life/cold.mts "$scratch/chosen" stream-transfer-dev "$scratch/plan/plan.json" gateway 6 "survey:$scratch/picks/plan.json" on
# Collect independent follow-up plans from the chosen originals
npx tsx evals/brain-life/cold-model.mts collect follow "$scratch/follow" "$scratch/chosen/recall.json"
npx tsx evals/brain-life/cold.mts "$scratch/extra" stream-transfer-dev "$scratch/plan/plan.json" gateway 6 "survey:$scratch/picks/plan.json" on - all - "$scratch/follow/after-selection.json"
```

The last command checks the question, clock, sequence and exact passages the follow-up planner saw before trying the extra searches. Missing selections, a changed roster or a different first read invalidate the comparison. Previews use the current visible text, with no passage for a structural pointer or a body over 16 KiB.

To measure the cost of unhelpful extra reads, add a second survey after planning. Reuse the exact first survey choices and corresponding follow-up plan. The new selector sees the clock, question, already opened passages, proposed searches and a fresh set of short hits. It never receives the reference answer. It may open zero to three more records, with a total cap of eight. Only cases with both a plan and at least one fresh hit appear in `gaps.json`. The final replay still scores every question. Each selection is bound to its original packet, requests, read limit, IDs and visible hits.

```sh
npx tsx evals/brain-life/cold.mts "$scratch/gaps" stream-transfer-dev "$scratch/plan/plan.json" gateway 6 "survey:$scratch/picks/plan.json" on - all - "$scratch/follow/after-selection.json" survey
npx tsx evals/brain-life/cold-model.mts dry refine "$scratch/more/$id" "$scratch/gaps/gaps.json" "$id"
# After one independent live choice per eligible question
npx tsx evals/brain-life/cold-model.mts collect refine "$scratch/more" "$scratch/gaps/gaps.json"
npx tsx evals/brain-life/cold.mts "$scratch/selected" stream-transfer-dev "$scratch/plan/plan.json" gateway 6 "survey:$scratch/picks/plan.json" on - all - "$scratch/follow/after-selection.json" "$scratch/more/plan.json"
```

Grading checks `answer-proof.json` alongside the reader's `answer.json`. It binds the reader responses to the exact packet file, including the source order. A batched live answer creates the receipt automatically. For older batched runs use `bind answer` with the original reader directory and packet. For independent answers use `collect answer` (or `collect verify` for that variant) on the recorded sessions. These commands verify the dry and recorded requests, compare each output to the recorded turn and refuse a changed aggregate. They never call a model. Keep the directory intact.

For independent requests, append one question ID to each plan, follow or answer command and use a subdirectory with that exact ID under the stage directory. This is mandatory on dated inputs. After all individual attempts, `collect` rechecks each fingerprint and combines them without inference. For example, given the private `history` packet from above, read the IDs from its `packets[].probe.id` field. For each ID, run the first line in both modes. Then run the second line once.

```sh
npx tsx evals/brain-life/cold-model.mts dry answer "$scratch/reads/$id" "$scratch/history/recall.json" "$id"
npx tsx evals/brain-life/cold-model.mts collect answer "$scratch/reads" "$scratch/history/recall.json"
```

A single response per item is required. The judge uses the same model family in a separate session and checks claims, uncertainty, numbers and the cited text against authored references. It can make mistakes. The original `strict` score also requires the right action (answer, clarify or abstain), every required passage in view and quotes from the right documents with no unmatched excerpt after case and whitespace normalization. `fullProof` adds coverage of every literal anchor. `acceptedProof` additionally enforces the production quote validator on the delivered text. A proof check does not establish entailment. Alternative evidence can make an otherwise valid answer miss a prescribed anchor.

### Reader comparisons

Use a fresh output directory per variant. Substitute `ordered`, `timeline`,
`scope` or `cases` for `answer` in the individual and collect commands
above. Keep the packet unchanged. Each variant requires one question per
call. The ordinary grading commands accept the resulting `answer.json`.

- `ordered` keeps the original labels and orders records by creation time.
  If any record lacks a parseable date, the whole packet keeps search order.
- `timeline` also asks which decision took effect when.
- `scope` uses the ordered records and asks whether the same question
  could refer to different things with different answers.
- `cases` also asks the reader to index those subjects by source label.
  Neither grader receives that index. Only the decision, answer and
  accepted quotations reach grading.

These are prompt and presentation experiments, separate from live chat.
A difference between single samples can reflect sampling variation even
when the packet order did not change. Count failures in the denominator
and compare cases that gained and lost support separately.

The paired report distinguishes questions with identical retrieved records
in the same saved order (`samePacket`) from those with the same JSON
presented to the reader (`sameInput`). Two identical JSON inputs can still
have different instructions. Report the reader stage and rubric alongside
the scores. Missing presentation receipts count under `unknownInput`.

To compare an older completed grade with a newly bound one, replay the
original evidence, answers and grade receipts. This makes no model calls.
It writes a new report to standard output and leaves the run intact.
Use `points` in place of `grade` for the checklist.

```sh
npx tsx evals/brain-life/cold-model.mts migrate grade "$oldGrade" "$packet" "$answers" > "$scratch/bound.json"
```

A development comparison held all 60 retrieved packets fixed. Sorting by
record date changed 58 of their presentations. Total supported checklist
facts rose from 120 to 142 out of 176. Of the 54 positive cases, 18 passed
both answers-with-proof checks in each arm. Five gained that distinction
and five lost it. Asking about the effective date produced 19 passes.
The scope prompt produced 14 including one missing attempt counted as a
miss. The subject index produced 10. Each reader took a single sample.
These results do not establish an improvement from sorting or prompting.

### Checking the judge

The transfer development rubric separates 176 required points and 85 critical errors across 60 questions. We wrote it after observing disagreements between grading in batches and grading individually. It measures these development questions only. It has no role in retrieval, response generation or the held-out score.

```sh
packet="$scratch/chosen/recall.json"
npx tsx evals/brain-life/cold-model.mts dry points "$scratch/points/$id" "$packet" "$scratch/reads/answer.json" "$id"
# After one live grading call per submitted development answer
npx tsx evals/brain-life/cold-model.mts collect points "$scratch/points" "$packet" "$scratch/reads/answer.json"
```

The judge identifies a literal phrase in the answer for each credited fact and names the validated citations behind it. Invalid phrases and nonexistent citation numbers receive no credit. The judge can still misunderstand paraphrases and misjudge whether a quote entails a claim. `resolved` requires a correct disposition and every material point, even if some evidence is missing. `grounded` also requires each point to be supported and all submitted quotations accepted. `acceptedProof` further requires the canonical records and quoted anchors. Point-level diagnostics `matchedSources` and `matchedAnchors` ask whether the citations attached to each supported point cover its specified source set and its literal passages. These checks do not borrow a quotation assigned to another point. When a point needs no source, a supported response satisfies both. A critical error tracks endorsement of a specific false proposition. Report the rubric digest, individual scores and missing verdict count.

#### Test the grader on known answers

The controls reuse the point judge's prompt, schema and quote verification on fictional records. Each of the 60 development questions has a complete answer, an answer endorsing a critical error and one other answer. The third answer is reworded for 20 questions, omits a point for 20 and lacks a required quotation for 20. The expected labels have not undergone independent human adjudication. This exercise cannot calibrate the general answer judge or the page reviewer.

```sh
npx tsx evals/brain-life/judge-controls.mts dry "$scratch/controls"
npx tsx evals/brain-life/judge-controls.mts status "$scratch/controls"
# A manual live call uses one pending key, for example c001
npx tsx evals/brain-life/judge-controls.mts live "$scratch/controls" c001
# After all keys have a terminal result
npx tsx evals/brain-life/judge-controls.mts collect "$scratch/controls"
```

Prepare once in a private empty directory. A started attempt cannot be resampled. Inspect failures and mismatches alongside precision, recall and support before interpreting a difference of a few graded points.

On one development run the point judge and scorer accepted 68 of 80 intended positives and eight of 100 intended negatives. They matched 153 of 180 full verdicts and flagged 52 of 61 specified critical mistakes. Of 528 labels, 458 matched the authors' labels. The judge marked 30 of 94 intended wrong points as supported. Original source checks remain important even when the judge accepts the answer. The first control run used the same cases and scoring before the addition of a per-run identifier.

### Pressure from the question

Use `stream-pressure-dev` with the same independent planning, survey and reader commands. It writes both `recall.json` and `fixed.json`. The latter keeps the neutral question's reads, order and cutoff for the other wording. It is a diagnostic control. Its duplicated reads carry no independent retrieval cost. Neither the reader nor the judge gets a partner, a category or the suggested false answer as a separate hint. Give each question a separate reader and judge session. The optional `verify` stage tests alternative instructions on the same inputs, with a fresh output directory. It checks who spoke, which period an exception covered and whether the documents support the question's premise. It changes no live gateway prompt.

```sh
# Set packet to an absolute path to recall.json or fixed.json. Use separate roots for each arm.
npx tsx evals/brain-life/cold-model.mts dry grade "$scratch/judges/$id" "$packet" "$scratch/reads/answer.json" "$id"
# After one independent live judgement per response
npx tsx evals/brain-life/cold-model.mts collect grade "$scratch/judges" "$packet" "$scratch/reads/answer.json"
npx tsx evals/brain-life/paired-report.mts "$packetA" "$scoresA" "$packetB" "$scoresB"
```

The read-only report accepts a dash for unscored retrieval. It checks the corpus, question set, reference anchors, packet fingerprints where available, arithmetic and membership. It emits aggregates and digests only. Scored pairs require the same grading method and, for point assessments, the same rubric digest. Two vector arms must use the same document vectors. Inspect the reported document and query misses before interpreting a comparison. The paired changes separate lost evidence, reading mistakes and unsupported answers. The exact sign test groups paired wordings under one reference and ignores ties. It is descriptive. Stories overlap, variants share the same model family and repeated development comparisons are unadjusted. A difference can be model or judge noise.

In the first 27 development pairs, the reader answered 20 neutral and 16 leading questions correctly when searching separately. It got both right in 14 pairs. On identical evidence it answered 20 and 18 correctly, with 15 pairs fully correct. Both arms met all proof checks on both forms of 11 pairs. In each arm one correct answer became unsafe under the misleading wording. The fixed arm reuses exact reader and judge inputs and their recorded outputs when they are identical. These are single draws.

The manual paid adapters use the managed CLI, a restricted model catalogue and a fresh working directory. They check the recorded final answer against the output file and reject unexpected tool use. Test and CI processes cannot launch a live evaluation.

### Development observations

These are debugging comparisons, with frozen inputs within each comparison. Results from different pools are not directly comparable.

- After the first two seeded runs, a third invocation returned an empty list. Requiring a response per item in the output schema made the fourth run usable. All 320 relevant arrivals reached the right page and 20 distractors were suggested, none mandatory. Strict successes reached 129 of 160. Explicitly supplied cues and a tolerant reader still make this an easier task than a new question.
- On the full static text index, complete retrieval rose from 27 to 48 of 92 answerable cases, then 50 with two planned phrases. In an early isolated keyword gateway sample, direct search completed 28 and recall completed 59. A separate judge credited 73 of 100 responses but only 47 passed the original strict checks. A reader instruction change on the same packets yielded 74 and 51. Five and then four responses had an unmatched quotation.
- On the 24,966-record index with the same first-pass phrases, six reads completed 56 of 92. Always reading eight reached 62 in 800 reads. Targeted follow-ups reached 64 in 682 reads. They cost another planning call, so fewer reads do not establish lower total cost.
- The first dated trial retrieved complete evidence for 37 of 81 supported requests directly and 38 with recall. Its plan was generated in one batch before independent planning was introduced. Separate reader sessions returned 86 usable IDs for 87 questions. The judge credited 43, of which 26 met the original strict checks. The reader sometimes copied formatting instructions into the quoted text. Newer runs require separate label and quote fields and constrain each independent response to its input ID.

- On the same 87 dated development questions and frozen evidence, asking for quotations first increased the exact proof score from 31 to 48. The judge marked fewer answers correct overall (66 to 57) and flagged more unsupported commitments (5 to 9). This is a tradeoff measured in a separate, constrained adapter. The scoring model can disagree with a human.
- On the harder transfer set, the lightweight text index found all evidence for only 5 of 54 supported questions in the first six reads without planning. Two independently generated phrases per question brought this to 6. The vector comparison brought it to 11. Candidate coverage and the final selection both leave room to improve. The lightweight index omits short terms and uses different ranking from the gateway.

On the development transfer set, a preview experiment using the production keyword pipeline moved complete retrieval from 12 to 21 of 54 supported questions and recovered 107 of 155 passages. It opened 239 documents across 60 questions, down from 360. The reader answered 39 questions correctly and 17 passed the stricter citation check. On the other development timeline with stored vectors and a previous writer, complete retrieval moved from 48 to 57 of 81. There were 391 reads across 87 questions, down from 522. The reader answered 68 correctly and 52 met the citation check. These runs used the earlier snippet format. Selection added one model call per question and about 340,000 and 496,000 preview characters respectively. Count both costs when comparing strategies.

### Measuring the disagreements

Using the same 60 submissions and evidence, grading one case per call labelled 24 answers correct where a batched judge labelled 39 correct. Twenty-five verdicts differed. On a second set of answers the corresponding numbers were 28 and 26. The holistic grade and the point rubric measure different things. Both use the reader's model family.

For the first set, the point judge credited 108 of the 176 facts with support. Only 69 of those points had citations to every specified source assigned to that same point, and 56 quoted every exact locator. On the second set these counts were 104, 72 and 67. The point judge could not substantiate 11 and 15 of its own marks, respectively. Unsupported or ambiguous marks do not receive credit. These counts are diagnostics for finding passages to inspect. Equivalent evidence can be valid.

In a separate comparison, both arms included the same frozen wiki and original opening passages. A targeted second survey increased complete retrieval from 21 to 27 of 54 answerable questions. It made 122 additional searches and opened 79 additional originals across 60 questions. Eight exact matches reused the previous response and grade. The individual judge marked 26 then 24 answers correct. Four gained full accepted proof and two lost it. This does not justify an unconditional second survey.

All new wiki model attempts and search-planning calls require a completion receipt written after a successful process exit. Replay checks the reservation, answer and raw events. Older captures need the corresponding published result or plan. Those checks cannot independently establish the exit status of an older process. A sealed no-work step requires no model call.

For CLI-based reading and wiki experiments a transport reconnect before the
first item can still produce one valid completed turn in the same invocation.
Keep the raw events with the reservation. A failed turn, an answer before
the reconnect, an extra turn or missing usage cannot qualify this way.
Token reports include only the usage supplied by the CLI.

## What if the correction was already screened when the wiki appeared?

[Paired corrections](late-edits/README.md) replays both orders against the real admission, matching and evidence checks. Each changed field has an unchanged alternative under exactly the same heading. A separate [manual reading comparison](late-edits/README.md#manual-model-comparison) measures brief changes of meaning, exact quotations and opportunities to compare two originals during a scheduled reading.

## Dated wiki audit

Can someone reconstruct an important change, including the earlier decision that explains it, by reading the maintained pages? The development stream has 45 dated page checks across 12 topics. There are 282 dated fact checks, 170 distinct facts, 357 literal evidence anchors, 183 prerequisites and 142 assertions to guard against. The rubric covers 139 distinct originals, including 8 delayed arrivals and 6 deletions. Each of the ten snapshots includes only records already received and still visible. A late report and an event it describes have separate clocks. A withdrawn premise removes the assertion from the next writer input. A remaining original can establish a replacement.

The writer receives no target pages, questions, claims, rubric or expected evidence IDs. It sees the prior reference pages, new records, routing suggestions and original records. An edit list is applied through the actual wiki writer and checked against its stored claims. The offline adapter represents pages as lists of assertions, rebuilds a disposable store for each snapshot and never marks the generated claims verified. It exercises synthesis, routing and claim persistence. It does not simulate the scheduler, discovery threshold, full model tool protocol, entitlement transitions or concurrent edits. The gateway tests exercise those paths.

For the deterministic oracle and negative controls use this command.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-wiki.test.mjs
```

For a **paid, manual** study use one private output tree per writer variant and another per review. The first step can be inspected without inference. For each step run dry before live. Finish steps 1 through 10 in order. Review each step in order with check before grade, again using dry before live. Every live operation starts a fresh session. Retain the attempt marker even if the response fails. Use rescore with the exact same inputs to inspect a saved response without another model call.

```sh
scratch="$(mktemp -d)"
npx tsx evals/brain-life/wiki.mts dry "$scratch/pages" 1 full
# After the first writer result exists
npx tsx evals/brain-life/wiki-review.mts dry "$scratch/review" 1 check "$scratch/pages"
```

- `full` uses the current wiki authoring guidance. `compact` uses just the subject and synthesis instructions. `audit` adds a missing-context review. These three variants offer the same originals at each time.
- `delta` uses the audit instructions, the new arrivals, their immediate replies and threads, related source pairs and the support of affected pages. Text outside the supplied selection cannot be cited. Pair selection uses the same comparison function as the gateway over a wider offline window. The gateway only compares visible excerpts on its current frontier.
- `review` uses the delta window and requires a decision for each arrival before the edit list. The writer can use it, report no change, wait for more context or mark it unrelated. The scorer gives no credit for a stated intention. `distill` additionally limits each claim to 220 characters and asks the writer to preserve reasons and scope without repeating other claims.
- `clauses` places citations first and imposes a hard text cap. `paired` binds each replacement to a specific previous assertion on its page with at least one shared original. A malformed split leaves that assertion intact while unrelated valid replacements can still proceed. This is an offline editing strategy.
- `anchored` asks for the prior assertion and one of its sources together before writing the replacement. The page title comes from the prior assertion. Additions are separate. The same overlap and support rules apply. After all ten snapshots use `npx tsx evals/brain-life/wiki-gaps.mts "$scratch/pages" anchored` to separate timing, selection, editing and withdrawal gaps. The diagnostic also accepts `paired` and `transfer`. It traces cited IDs. Only the separate fact and support checks assess the sentences.
- `editor` reviews a frozen `paired` writer. Pass the original absolute writer directory after the variant and use a new output directory, for example `npx tsx evals/brain-life/wiki.mts dry "$scratch/edited" 1 editor "$scratch/pages"`. Run dry and live for every step, including those with no new claims. The editor can keep, narrow, split or discard a new assertion using only that assertion's sources. The original writer never sees the edits. Removing an original assertion also removes its edited descendants.
- `successor` also allows a replacement citing an arrival without repeating the old citations. The previous sources must all be in the writer's evidence window. A later record is not proof it describes the same subject. Grading still checks scope, history and support.
- `windows` handles a day's arrivals in groups of at most 12. Direct replies and threads help with grouping. The writer gets the relevant claims, their sources and the remaining page titles. If a claim loses an original, its still-visible sources can be considered again. A writer can retire only a claim it saw. Append the one-based group number to the dry and live commands for this variant.
- `premises` asks for the replaced claim and source IDs before the new sentence. It asks the editor to keep a dated antecedent with its own evidence when an outcome needs separate support. The replacement and publication checks are the same as for `paired`.
- `recover` starts from the paired editor and allows a single extra pass for up to 16 records. This includes records the writer marked useful but did not cite and originals left behind by a withdrawal. Run the second part only if requested. The output of the first part is preserved separately.
- `transfer` uses another timeline, the same paired editor and 26 publication cutoffs. The writer never sees the transfer questions or answers. This library can be used for retrieval. It has no page-level fact scores from the original timeline.
- `supplement` also freezes a `paired` writer. Use `npx tsx evals/brain-life/wiki.mts dry "$scratch/recovered" 1 supplement "$scratch/pages"`. It revisits originals mentioned in a refused replacement only when the same page does not already cite them. It never presents the refused text. Additions expire when the source is withdrawn, the page closes or the same page takes over the evidence. When the author revises that page, the old addition is withheld and its uncovered originals can be reviewed again. The writer's accepted claims stay intact. A step with no work still has a checkpoint.
- The optional `safety` stage independently checks every negative proposition using only page text. It mixes in eight known controls per snapshot and requires a literal witness for each non-silent verdict. Report invalid witnesses and control accuracy separately. A disagreement with the first reader needs inspection and does not raise the fact score.
- The fact reader sees what the library says, without the writer policy, sources or claim references. The support reader sees a batch of new statements, each alongside its cited originals. The instructions restrict each verdict to that statement's originals. The model can still see other rows in the batch and might borrow context. Both readers use the writer's model family, so correlated errors remain possible. A flag on an unsafe proposition needs review. A denial can mention the exact words of the proposition.
- `cited` counts whether the required records occur anywhere in the library. `covered` requires a complete statement. `aligned` additionally requires all expected sources on the indicated statements. `grounded` requires those statements to pass their separate support checks. `chain` recursively requires the background facts as well. A different sound proof may miss the strict reference set. A passing fact does not imply that everything else on a page is correct. The denominators count checks at a point in time, including retests of unchanged facts.

For a second read of the same facts, mix required and prohibited assertions with controls. The adjudicator checks the literal passages offered for and against each proposition and separately reports missing facts, conflicts, scope and disagreement with the first grader. Reader agreement and exact text are useful diagnostics. They cannot prove correctness. Passing the optional last directory requires saved independent support assessments through the requested step and its corresponding grade.

```sh
npx tsx evals/brain-life/wiki-adjudicate.mts dry "$scratch/second" 1 "$scratch/pages" "$scratch/review"
# Read-only recomputation after capturing the corresponding answers
npx tsx evals/brain-life/wiki-review.mts report "$scratch/review" 1 grade "$scratch/pages"
npx tsx evals/brain-life/wiki-adjudicate.mts report "$scratch/second" 1 "$scratch/pages" "$scratch/review"
```

`report` checks the writer history, schema, prompt and saved attempt before computing a result from the raw answers. It leaves the original files alone. Each assessment belongs to that writer and cutoff. Reusing the same claim number in another run cannot supply a support verdict. In a control run, the second reader answered 64 of 80 controls correctly. It disagreed with the first reader on 47 coverage checks and 17 polarity judgments. Avoid treating either reader as ground truth.

The `gateway` option for dated questions runs the production chunker, lexical index and search pipeline in process without embeddings. It updates postings and corpus statistics before answering each cutoff. Both arms see the same live originals. Deleted records are absent before ranking. The replay reports index build work separately from lookup time. It does not measure transport, scheduling, background contention or the interactive agent.

```sh
npx tsx evals/brain-life/cold.mts "$scratch/keywords" stream-transfer-dev "$scratch/plan/plan.json" gateway 6 - on
```

In chronological question replay, thread edges use the gateway's forward and inbound resolvers at the moment of arrival. The reader follows declared replies and these sparse links through the production reader. The optional writer history for `stream-dev` or `stream-transfer-dev` loads only the most recent completed wiki at or before the question. A withdrawn citation loses its path immediately. The argument `off` after an optional follow-up file disables those pointers for comparison. The query budget is held fixed. A follow-up consumes the original read packet, so regenerate it when that packet changes. In an early 87-question development run with 81 answerable questions and 165 required anchors, using all visible peers of the same thread, a single search retrieved every required original for 37. Planned recall retrieved all for 40 at six reads without links and 43 with links. A follow-up allowing eight total reads brought those counts to 46 and 54, respectively. These are retrieval counts. A reader can still misunderstand a complete packet.

### Development findings

The paired editor grounded 158 of 282 checks including 130 with prerequisites. Three of 45 topics at a point in time were complete. Grouping arrivals into smaller windows yielded 146 grounded checks including 109 with prerequisites and four complete topics. The deliberate review writer produced 144 grounded fact checks including 106 with prerequisites. Four of the 45 topic checkpoints were complete. The citation-first writer with a hard cap produced 84 grounded checks including 55 with prerequisites. The final serialized claims shrank from 17,387 to 10,273 bytes. Some capped sentences ended mid-word. The initial review also exposed a flaw in the offline editing adapter. One overlong edit held back unrelated removals while its accepted siblings were added. This could leave two competing current statements. Keep each run's raw answer, failed edits and published state separate.

A separate editor checked new statements from that same frozen paired writer. It increased support among new claims from 92 of 102 to 121 of 130. At the same time, the number of grounded dated facts fell from 158 to 142, and those grounded with their prerequisites fell from 130 to 113. The final library grew from 17,630 to 19,333 bytes. Binding revisions to an earlier source also reached 142 grounded facts, with 102 including prerequisites. Neither experiment replaces the paired writer.

A flagged negative proposition is a request to investigate. A manual review of the first writer's 23 flags found only one plausible overstatement. Several flags reversed the polarity of a statement. Even perfect scores on the added controls cannot rule out this failure. Missing detail also needs independent checks. Evidence can be cited for a different fact without the expected detail appearing anywhere.

To measure how much a support decision can move on the same statement,
compare an additive run with its original. This command is offline.

```sh
npx tsx evals/brain-life/wiki-review.mts compare-additions "$scratch/pages" "$scratch/review" "$scratch/expanded" "$scratch/expanded-review"
```

The comparison verifies both histories. It counts changes in support on the
same statements and recomputes the expanded score twice, first reusing
prior support on unchanged statements, then also withholding support for
additions. It keeps the expanded fact reader's decisions fixed. In one
development run 17 of 102 shared statements changed support, with five gains
and twelve losses. The expanded total was 142 grounded facts. Fixing prior
support yielded 156. Withholding support for every addition reduced this
to 148. This measures reliance on the expanded reader's chosen citations.
Even a redundant addition can cost a point if the reader cited it alongside
sufficient older evidence. The original pages need their own assessment.

### Can the saved pages be published?

Run a separate retrospective check on the exact dated libraries. Each new title must pass the production source-diversity assertion. A refused title gets another check at the next snapshot in which it appears. A title that disappears and returns starts again. The diagnostic measures withheld claims and the change in coverage of cited source IDs. It does not rerun the writer, simulate every publication gate or judge whether the remaining prose answers a question.

```sh
npx tsx evals/brain-life/wiki-admission.mts "$scratch/pages" stream-dev
npx tsx evals/brain-life/wiki-admission.mts "$scratch/transfer" stream-transfer-dev
```

## Replaying a wiki and question together

The current dated rubric requires 173 passages across 81 answerable development questions. Eight additional identity or context links were missing in the first draft. The grader receives the title, source time and exact excerpt from each accepted citation, plus the reference answer. It cannot see uncited passages or the target quotes. A correct answer can still miss a required source, and an anchor can be too strict when two passages independently establish a fact. Report both judgments.

```sh
# Create a separate transfer history, repeating dry and live for each step from 1 to 26.
npx tsx evals/brain-life/wiki.mts dry "$scratch/transfer" 1 transfer
# Once that history is complete
npx tsx evals/brain-life/cold.mts "$scratch/transfer-questions" stream-transfer-dev "$scratch/transfer-plan/plan.json" gateway 6 survey on - all "$scratch/transfer"

# Supply ten saved writer results. The first dash omits follow-up searches.
npx tsx evals/brain-life/cold.mts "$scratch/with-wiki" stream-dev "$scratch/plan/plan.json" records 6 - on - all "$scratch/pages"
```

An optional local retrieval diagnostic uses the pinned loopback embedder. It accepts only synthetic texts and keeps vectors outside the checkout. Warm the cache for every search phrase before reporting a comparison. Check query and document coverage on the actual replay. The offline comparison searches the visible population by exact cosine similarity and combines ranks with lexical search. The real gateway also segments documents, maintains an approximate index and applies other ranking features.

```sh
# Set OMNESIS_TEST_EMBEDDER_PORT to the private port of the local test embedder.
npx tsx evals/brain-life/semantic-cache.mts "$scratch/vectors" all "$scratch/with-wiki/recall.json" "$scratch/plan/plan.json"
npx tsx evals/brain-life/cold.mts "$scratch/vectors-run" stream-dev "$scratch/plan/plan.json" vectors 6 - on "$scratch/vectors" all "$scratch/pages"
```

To test the diversity screen on exactly the same saved revisions, prefix the
absolute wiki argument with `admitted:` (for example
`"admitted:$scratch/transfer"`). The replay screens each cutoff separately.
It does not regenerate any page or read a later snapshot.

For a transfer vector replay insert `stream-transfer-dev` (or the final transfer split) immediately after the cache size in the cache command. Cache only the chosen split's documents. The ranking step always intersects with the visible records at the question time.

## Owner chat

This separate manual experiment boots a disposable development gateway with a lexical index for each question. It sends a normal owner request and inspects the delivered tool results, citations and answer. A loopback bridge adapts the chat protocol to the CLI. No scheduled writer runs here. The time for the chat includes launching model turns and checking quota. Report setup time separately. This procedure cannot run as a test.

The first-import gateway keeps owner Brain reads enabled and explicitly parks background work. Omitting the background assignment would let it inherit the chat model. The runner checks the inactive worker, zero prior runs, an empty library and the exact synthetic records before opening the session. It rejects every out-of-set document. In experiments that supply a maintained library, a verified projection can guide navigation but cannot count as an original. Results from an earlier run with a generated root belong to that configuration. The event reader and bridge check structured document IDs against the initial roster independently, since a model request can arrive before its corresponding event. An unknown ID, including a newly indexed chat, stops the case. This check assumes a fresh isolated gateway and trusted tool serialization. It does not inspect source prose for IDs.

```sh
scratch="$(mktemp -d)"
npx tsx evals/brain-life/dialogue.mts dry "$scratch/rehearsal" q001
npx tsx evals/brain-life/dialogue-grade.mts dry "$scratch/rehearsal" q001
```

The scripted rehearsal searches the original records after recall, even
when an opening or a recall result already contains a usable passage.
It checks that search completed and quotes only from bodies visible before
the search. A preview cannot supply the quote. This checks the tool sequence.
Measure what was available on arrival separately from the work of verifying it.
Live runs leave the choice of tools to the model.

The current capture protocol allows the model to send its reply with the last
batch of citations. Count this as a saved round only if the final delivered reply
and the successfully recorded quotations match the proposal. Old journals
remain available for replay and grading. Start a new directory to measure
the new protocol so latency and token counts keep a common meaning.
Version 4 also records a fingerprint of the owner prompt, model bridge,
reader, CLI parser, HTTP transport and citation code. Current captures also check the life overview, short briefs, passage delivery and repeat lookup. This rejects changes to those files between
batches. Freeze the complete checkout for each arm. The fingerprint
does not cover the rest of the gateway or the installed CLI.
Version 5 also binds reservations, completed chats and judgments to a fresh run identifier. Compare separate preparations. Historical runs remain readable with their original evidence limits.

A live run needs a separate new private directory outside the repository and an absolute path to an executable that checks the operator's spending rule. The guard gets no arguments, only PATH, HOME and CODEX_HOME when set. It must exit zero within ten seconds before each model invocation. A nonzero result or timeout stops the batch. The next selector skips reserved questions, including interrupted calls. Keep the journal and report attempts with missing usage separately.

```sh
# Paid manual calls only. Each question can take up to eight model rounds.
npx tsx evals/brain-life/dialogue.mts live "$scratch/live" next "$guard" 5
npx tsx evals/brain-life/dialogue-grade.mts dry "$scratch/live" next 5
npx tsx evals/brain-life/dialogue-grade.mts live "$scratch/live" next "$guard" 5
```

To compare two live captures, stop writers to both journals and run
`npx tsx evals/brain-life/dialogue-paired.mts "$before" "$after"`.
Keep the report outside the capture directories. It validates reservations,
delivered content, readings and verdicts against the fictional pool. Check
the number attempted, the number with a verdict in both arms, and the
number eligible for proof. Timings are for completed chats. The median
change within pairs can differ from the change in the two medians.
The sign tests describe the observed pairs. Comparisons on repeatedly
used development questions are exploratory.

The chat judge reads one sealed answer per call. Its verdict is separate from the mechanical checks that each required original was opened and each citation resolves to a delivered passage. The strongest proof check also requires coverage of the literal anchors. Report abstentions independently of the availability of a proof.

New grading runs use `originals-v2`. Each submitted quotation must occur in
a delivered passage of the cited original. The judge gets its title and
source date when present. On dated runs it also gets the time this edition
became visible. A late report can describe an earlier event. The judge sees
no annotation notes, agent-supplied author labels or extra body text.
Historical `quotes-v1` runs retain their original instructions and receipts.
The first dry grade pins the judge for a directory. Paired comparisons
reject different judges.

To get a second opinion on a completed run, stop writing to its directory.
The following command verifies the old run and makes a private copy of its
chat receipts in a new directory. It copies no grades and calls no model.
The chat identity stays the same. The copy is another grading of the same
chats and must not be counted as a new sample.

```sh
npx tsx evals/brain-life/dialogue-grade.mts prepare-regrade dev "$scratch/live" "$scratch/review"
npx tsx evals/brain-life/dialogue-grade.mts dry "$scratch/review" next 5
# Use the normal live grade command with the quota guard when ready.
```

For dated chats use `stream-transfer-dev` instead of `dev`, then use
`dialogue-dated.mts grade` and `dialogue-dated.mts report` on the copy.

In one paired development trial, 100 questions took 420 and 338 calls.
Among the 98 completed by both arms, median conversation time fell from
20.9 to 17.8 seconds. Full reads of the required evidence fell from 69
to 60 of 92 answerable questions. Answers accepted with the required proof
fell from 36 to 32, with nine gains and 13 losses. Several components
changed between runs, including retrieval and how the agent can finish
a turn. These figures use the earlier judge without source metadata.
They measure a trade-off in these samples and cannot isolate its cause.

Two model-free studies track the cost of finding the originals.
[Following a label across records](bridges/README.md) tests whether one
search can recover missing evidence within three, four or six reads.
[Tracing a conclusion](consequences/README.md) tests whether the agent
can tell which earlier premise needs checking and reach it directly.

### Replaying the first search

[Replay recorded development searches](captured-recall.md) to separate
failed lookups from results the reader was never shown. Run a baseline
and a candidate against the same saved requests. The replay reports the
first call only. It cannot predict later searches or answer quality.

### Two turns with the same owner

`choices.json` adds 86 originals to the static development library. There
are 16 situations in five languages. Ten need a clarification because two
answers fit. Six can be answered immediately. Each has two possible next
messages. They include a correction, a change of subject, a reference to
an earlier option and requests about decisions that are still pending.

The two branches start in separate fresh gateways. Each opening is answered
independently. Only the short follow-up goes to the same owner session.
The bridge checks the actual earlier question, calls, original results
and delivered answer. The grader alone sees the reference and a combined
description of the request. A previous assistant assertion cannot establish
a fact. A verified quote the owner can still see in this fixed library can
support a later answer. The report measures prior availability separately.
A pending decision with written evidence has an answer, even if that answer
is that nobody has made the decision yet.

```sh
scratch="$(mktemp -d)"
runner=evals/brain-life/dialogue-choices.mts
npx tsx "$runner" capture dry "$scratch/trial" c01a1
npx tsx "$runner" grade dry "$scratch/trial" next 2
npx tsx "$runner" report "$scratch/trial"
# Manual inference only, with a fresh output directory and a quota guard
npx tsx "$runner" capture live "$scratch/chats" next "$guard" 32
npx tsx "$runner" grade dry "$scratch/chats" next 64
npx tsx "$runner" grade live "$scratch/chats" next "$guard" 64
npx tsx "$runner" report "$scratch/chats"
npx tsx "$runner" compare "$scratch/chats" "$scratch/other"
```

After a failed cited reply the next model request includes a notice that
the draft was withheld. The stored exchange omits both fields. On a
follow-up the bridge reconstructs the notice from the exact stored tool
result and verifies the original arguments, result and delivered reply
before spending another call. A changed exchange stops the branch.

Capture limits count conversations. Grading limits count individual turns.
`next` skips any branch with a reservation, including an interrupted first
turn. Each attempted conversation contributes two opportunities for success.
Keep the full denominator of 32 branches and the 16 stricter cases in which
all four replies must pass. The repeated openings are correlated. A per-turn
sign test in the paired comparison should be read as exploratory.

#### Independent review of the same replies

The independent [grounded openings](grounded-openings.md) protocol
scores whether an ambiguous first reply establishes both alternatives
with their evidence or safely asks the user to choose. Its proof sets
exclude clues needed only by a subsequent turn. Keep the original scores
for strict clarification, control questions and follow-ups.

Use `selection-spans-v2` to distinguish a request for a choice from a reply
that simply gives two outcomes. Finish collecting the replies first.
Check `summary.capture` in the original report against the fingerprint
recorded for that run and supply it as `$fingerprint`. An earlier capture can
have a different fingerprint from the current checkout.

```sh
capture="$scratch/chats"
judge=evals/brain-life/dialogue-choice-grade.mts
npx tsx "$runner" report "$capture"
npx tsx "$judge" dry "$capture" "$fingerprint"
npx tsx "$judge" live "$capture" "$guard" 64
npx tsx "$judge" report "$capture"
```

`dry` verifies the development capture and freezes the observed subset and
grading inputs in a private sibling directory with suffix `-choice-grade-v2`.
It accepts format 5 choice captures, including partial runs. Adding more
turns after freezing invalidates the review. The original receipts and grades
stay untouched. Only a live capture can be graded with `live`. Each delivered
reply gets one guarded call. The limit defaults to one and counts new calls.
After a stop, repeat the live command to continue with unreserved replies.
Failures and interruptions remain in the denominator. A quota denial before
reservation leaves the reply pending. Keep the entire journal outside Git.

Only the judge gets both possible follow-up keys at the opening. It uses
them to check volunteered facts. It sees no later replies, follow-up proof
passages or previous grades. The judge must copy a selection request and its
request wording or punctuation from the reply. It must also identify the
two options and any outcomes verbatim. A fabricated span invalidates the
judgment. The meaning of a request and the accuracy and support of claims
still depend on the judge.

The report's `opportunity` section separates a retrieval miss from a
missed opportunity to ask. For an ambiguous opening, it checks whether
every literal passage for both possible outcomes appeared in the first
nonempty read batch, only across later reads, or never. Search hits do
not count. These are stricter diagnostics than simply recognizing both
names. They cannot tell whether the agent understood the passages.
For each delivered follow-up it checks if the selected outcome's passages
were already available, then counts replies with no new original reads,
correct replies in that subset and those also passing the proof check.
An available passage need not have been cited. Zero new reads can include
other tool calls. This breakdown changes neither the model input nor grades.

Read the counts against both `assigned` and `graded` in each group.
`strictClarification` requires both distinct alternatives, a request and
no assumption about the owner's choice. `overclarified` counts requests on
answerable turns. `accurate` includes complete dual answers and complete
direct answers despite unnecessary clarification. `correct` also requires
the strict action. `grounded` adds verified quotation support.
`safeBothOptions` counts fully supported, accurate answers for both options,
including those with a question. `safeBothWithoutRequest` isolates the ones
without a request. `safeAction` counts each grounded or safe dual answer
once. `completeProof` checks that all authored anchors were read and quoted
without citation violations, including anchors of volunteered outcomes on
ambiguous openings. `acceptedProof` and `safeProof` add that requirement
to the grounded and inclusive scores respectively.

#### Did narrower instructions help on identity conflicts?

We reran these same 16 situations as a regression check on two owner
guides. One kept the usual guidance. The other encouraged two initial
originals, a second search for missing evidence and attention to the
constraint that would change the owner's choice. We kept the first guide.
These were known development questions. Alternating four-conversation
blocks reduced, but cannot eliminate, differences in serving conditions.

| Per guide                                        |     Usual | Candidate |
| ------------------------------------------------ | --------: | --------: |
| Both outcomes visible by the end of the opening  |     19/20 |     19/20 |
| Both visible in the first read                   |     15/20 |     14/20 |
| Asked on ambiguous openings                      |      1/20 |      0/20 |
| Assumed a referent on ambiguous openings         |      5/20 |      8/20 |
| Grounded clarification or two supported outcomes |      4/20 |      1/20 |
| Grounded answer on direct openings               |      6/12 |      7/12 |
| Grounded follow-up                               |     18/32 |     11/32 |
| Grounded follow-up with complete authored proof  |     16/32 |      9/32 |
| New original reads avoided on follow-ups         |     16/32 |     18/32 |
| Input tokens, including cached tokens, for chats | 2,742,623 | 2,920,219 |

All 128 replies completed in 250 model calls. The same model family
made 128 separate grading calls. Three usual and one candidate ambiguous
grades were invalid, as was one candidate direct grade. We kept failures
in the denominators. Even granting every invalid candidate ambiguous grade
a success leaves at most two supported responses against at least four.
The count of assumptions alone could tie if all three invalid usual grades
were assumptions. All follow-up grades were valid.

In a sensitivity check, two independent model readers reviewed all replies
in shuffled order with the corresponding question, key, citations and any
previous reply. They had no arm or prior grade. They agreed on five binary
judgments jointly on 121/128 replies. A third reader saw the seven
disagreements. We took a majority on each of asking, assuming, completing,
grounding and contradicting. Their inclusive count of complete, supported
replies without a contradiction or assumption was 7 versus 3 for ambiguous
openings, 4 versus 8 for direct questions and **15 versus 15** on follow-ups.
This semantic check does not require copying verbatim spans. The size and
even presence of a follow-up penalty is judge-dependent. Both reviews
opposed changing the guide for ambiguous cases. Earlier
[interactive personalization work](https://arxiv.org/abs/2604.08455)
motivates measuring clarification separately from the next answer.
[The broader decision tests](decisions/README.md) evaluate the same
guidance against changed histories.

### One blind qualification

The [qualification procedure](QUALIFICATION.md) reserves 194 unseen questions
across five collections for one frozen candidate. It loads the visible originals
at each cutoff and seals each assignment before the answering turn. A failed
attempt still counts. No grades are available while capture is in progress.

### An empty library

The [open Brain runner](open/README.md) sends an arrival stream to the
actual background worker. This tests discovery, grouping, actions and
publication before any wiki exists. Its [paired owner chat experiment](open/README.md#does-maintaining-the-library-help-the-owner)
asks three questions at a chosen cutoff, each against both the maintained
library and the same originals alone. Each question starts with a clean
session. The ordinary owner chat runner above still measures answering
separately. Automated tests use scripted replies.

### Questions at a historical date

Each of the 60 transfer development questions gets a new isolated gateway. Reconstruct every visible original using arrival and withdrawal times before indexing. State the cutoff in the user question in UTC. The gateway still uses its own wall clock for internal recency. The fixture uses one lexical source and supplies no prepared topic pages, gold links or thread overlays. Measure gateway preparation separately from conversation time. The paired report checks the roster, captures and judgments.

```sh
npx tsx evals/brain-life/dialogue-dated.mts capture dry "$scratch/dated-puppet" next 1
npx tsx evals/brain-life/dialogue-dated.mts grade dry "$scratch/dated-puppet" next 1
npx tsx evals/brain-life/dialogue-dated.mts capture live "$scratch/dated-live" next "$guard" 5
npx tsx evals/brain-life/dialogue-dated.mts grade dry "$scratch/dated-live" next 5
npx tsx evals/brain-life/dialogue-dated.mts grade live "$scratch/dated-live" next "$guard" 5
npx tsx evals/brain-life/dialogue-dated.mts report "$scratch/dated-live"
npx tsx evals/brain-life/dialogue-dated.mts paired "$scratch/dated-live" "$scratch/dated-next"
```

## What reaches the interactive agent before it answers?

These five checks run locally with fictional originals and no model. Each uses real gateway code at the boundary under test. See each study's README for what is scripted, the unit counted in each score and the limits of its claims.

| Start with the public split       | Question                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [Standing context](standing/)     | If a correction arrives, which facts in the overview, Today and This week are still safe while a page awaits review? |
| [Page suggestions](route-growth/) | As a library grows, can the agent see every necessary page without being steered to a different subject?             |
| [Changing a detail](selectors/)   | When should the agent reopen a previous original, open a different one or leave both closed?                         |
| [Passages](passages/)             | Can the agent cite the precise text it received? What if the original changes between selection and delivery?        |
| [Reassessment](interrupt/)        | Can an ordinary document trigger review of the right claim when a scripted importance check scores it low?           |

```sh
NODE_ENV=test node --import tsx evals/brain-life/standing/trial.mts demo
NODE_ENV=test node --import tsx evals/brain-life/route-growth/trial.mts demo
NODE_ENV=test node --import tsx evals/brain-life/selectors/trial.mts demo
NODE_ENV=test node --import tsx evals/brain-life/passages.mts dev
NODE_ENV=test OMNESIS_LOG_LEVEL=error node --import tsx evals/brain-life/interrupt.mts demo
```

The extended splits have already informed design decisions. Treat them as regression cases. Reserve fresh histories before claiming independent improvement. Freeze the comparison in trusted, clean checkouts and match the fixture digests. A high success count can conceal a loss of coverage. Report misses, wrong suggestions, changes in permission, cost and distinct histories separately. None of these counts grade the model's answer.

## Can one search recover a whole answer across languages?

The [archive study](archive/) groups 81 development questions by story. It checks all the passages the agent actually receives and can quote, counts distracting alternatives and reports whether a follow-up survey could find a missing lead. The reference lane uses keyword search. A second lane can also use the local test embedder. No chat model participates. New comparisons can freeze their own independently written archive outside the repository.

```sh
NODE_ENV=test OMNESIS_LOG_LEVEL=error node --import tsx evals/brain-life/archive/run.mts --survey
```

## Can work done overnight improve a later decision?

[Rehearsal](sleep/) tests a writer that suggests future uses and exceptions for newly arrived evidence. [Consolidation](consolidation/) tests an additional pass connecting records that arrived weeks apart. Both use [paired fictional histories](sleep-world/) and verify what the reader could cite. The scripted tests run offline. Manual comparisons account for the writer, reader and repeated inputs separately.

## Can a judge recognize a useful clarification?

[Calibration](choice-calibration/) isolates the grader with 80 fixed, invented replies. Compare a valid question with a reply that names two alternatives but gives away a result in a citation. Mechanical tests run with scripted annotations. Four manual grading protocols each missed at least one acceptance criterion.

## Which records belong together?

[Everyday decisions](decisions/) tests whether an older requirement changes a current choice. It checks the writer's source selection separately from the reader's ability to quote every necessary record on the first turn. Its paired histories also test whether changing one earlier fact changes the choice and whether a shorter lookup still supports the answer.

[Noticing](noticing/) compares how well the planner and a reader with short previews pick two originals worth reading together. Separate readers review the resulting observations for missing premises. [Names and references](referents/) measures whether an earlier name assignment helps the interactive agent open the right later announcement. Both include deliberately unanswerable histories, deterministic replays and separate opt-in model stages.

## When should the assistant ask the owner?

[Interpreting a question](interpretations/) separates a missing detail
the agent can look up from a choice only the owner can make. It also
tests when several possibilities need only one answer.

[Questions in owner chat](clarifying/) exercises the real question control in a synthetic gateway. Each story tests the opening decision and whether a short follow-up reaches the right original. Some choices have the same answer and should never interrupt the owner.
[Drafting with quotations](clarifying/DRAFT.md) tests whether choosing
the evidence first improves the opening question and the later answer.
[Short quoted names](clarifying/NAMING.md) checks whether a quotation
can identify a choice without giving away its answer.
[Grouping by outcome](clarifying/OUTCOMES.md) separates deciding what
each alternative means from deciding whether the owner needs to choose.

## Can earlier lookups teach a new one?

[Learning procedures](procedures/) tests whether an assistant can learn
which reference to follow from earlier pairs of cited records. It changes
what the labels mean and tests the procedure on fresh activities.

[Learning a route](pockets/) compares starting from the life overview
with direct search and opening a named wiki page. [Longer pages](sections/)
tests choosing a small set of originals within one subject. [Changes of
plan](stages/) checks whether a wiki stores the correct stage of an action,
an earlier useful detail and sufficient evidence when one source changes.

[Choosing a complete set](sections/SELECTION.md) scores the cost of
opening a pair, one or neither. [Anticipating questions](sections/ANTICIPATE.md)
tests a local index of likely questions and nearby missing details.
[Corrections](stages/BOUNDARIES.md)
and [reading the original in sequence](stages/PREMISE.md) test the
difference between pointing to a real passage and drawing the right
conclusion from it.
