# A decade with Sacha Bellamy

This is an offline extension of the [fictional household](../universes/sacha-bellamy/README.md). It never connects to a gateway. Its two questions are whether a later record reaches the right page, and whether a reader can reconstruct a decision when similar but irrelevant evidence is present.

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

Each pass invokes Codex once in an ephemeral read-only session with user configuration, shell, plugins, apps, web search and hooks disabled. Each directory accepts one live attempt. Pass two requires a first result, an identical corpus digest and a different input digest. To score an existing output again on the matching checkout, use `rescore` instead of `live`. Never delete an attempt marker to retry an expensive pass.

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
