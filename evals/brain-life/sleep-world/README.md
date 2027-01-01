# Sleep World

Can a memory writer discover a useful connection **before** it knows what the owner will ask? Each fictional timeline ends in a new decision. The last record offers four named choices. The reader must choose one or answer `UNKNOWN` and cite the deciding originals in either case.

For example, a development story starts with a damaged costume and a film reel that came back cracked. Much later the owner wants to lend surveying instruments. The earlier incidents explain how to tag and photograph the equipment. In the paired story one condition changes. The same options and question now require a different choice.

## Populations

| Measure                                  | Development | Holdout |
| ---------------------------------------- | ----------: | ------: |
| Independently authored histories         |          16 |      16 |
| Runs including the paired versions       |          32 |      32 |
| Time steps including the decision        |         132 |     148 |
| New records across runs                  |         270 |     304 |
| Edits / removals                         |      10 / 4 |   8 / 2 |
| Decisions requiring clarification        |           8 |       8 |
| Answerable decisions per option position |           6 |       6 |
| Prior evidence requirements across runs  |          84 |      90 |

Each timeline spans 313–786 days in four or five steps. Each pair varies exactly one earlier body or deletion. The timelines share original IDs within a pair. **Never put the two members in the same store or model session.** An edit keeps the original ID and creation date and changes its update date. Removed originals leave the active set.

Every answerable decision requires evidence from at least two earlier time steps. The standalone question shares no exact word of six or more letters with the title or body of any required prior record, after Unicode normalization and case folding. Short words, synonyms, the final offer and incidental records can still help retrieval. Earlier records and the question contain none of the four option names. Distractors include similar people, old rules, other people's choices, proposed changes and seemingly relevant records about a different object.

## Reproduce without a model

From the repository root, run the fixture checks and the development retrieval controls.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-sleep-world.test.mjs
node --import tsx --input-type=module -e 'import {developmentControls} from "./evals/brain-life/sleep-world/controls.mts"; console.table(developmentControls(3))'
```

The controls grant all final arrivals to every reader. They select up to three earlier originals per decision and check the evidence **available** to that reader. Word matching counts distinct common words of three or more letters, with newer records breaking ties. The expanded query includes all final arrivals. The byte total counts UTF-8 content of the selected prior records, excluding titles, metadata and framing.

| Development selector          | Prior slots present / 84 | Complete runs / 32 | Complete pairs / 16 | Prior bytes |
| ----------------------------- | -----------------------: | -----------------: | ------------------: | ----------: |
| Newest                        |                       34 |                  0 |                   0 |      16,357 |
| Oldest                        |                       36 |                  3 |                   1 |      16,927 |
| Longest body                  |                       31 |                  1 |                   0 |      21,543 |
| Shortest body                 |                       22 |                  1 |                   0 |      11,788 |
| Longest title                 |                       39 |                  3 |                   1 |      16,101 |
| Question words                |                       23 |                  0 |                   0 |      17,928 |
| Expanded query                |                       36 |                  0 |                   0 |      18,420 |
| All current history, uncapped |                       84 |                 32 |                  16 |      39,606 |

These are construction checks on individual timelines. A reader can guess a correct label with incomplete evidence. Even a reader with every original can misinterpret it. No model or production retrieval engine contributes to this table.

## Capture protocol

1. Use `writer.mts` in the offline host. Pick `schedule("dev")` while developing. Keep the full `world(split,id)` in the host. Send only `checkpoint(split,id,count)` to the writer for counts 1 through `stages.length - 1`. Each checkpoint contains the current clock, all active originals and that step’s removals. Incremental hosts may use the corresponding `upserts` and `removes` instead. Revalidate old memory links after every change.
2. Freeze the artifacts and associated work before the final arrivals. The writer must have no access to the source tree, future rows, questions, gold, other runs or hidden arm metadata.
3. Deliver the last stage. Only now use `prefix.mts` to obtain `question(split,id)` for a custom protocol, or `prompt(split,id)` for the standard instructions. Build the reader's current index with `prefix(source, source.stages.length)`. Record reader-delivered originals independently of its answer.
4. Compare a reader with frozen memories against the same reader with access to the same current originals, same interference, same budgets and no memories. Also try separate individual facts without the links to isolate the benefit of grouping. Record time, token and byte costs for writing, storage and reading separately. Lock the protocol before holdout capture. A held-out result is meaningful only while the writer, reader and tuning process stay blind.
5. Load `gold.mts` in the evaluator after capture. `manifest(split)` verifies the chronology, interventions, support, answer balance and pinned digest. `reference` is solely for dry checks. The keys are versioned files in a public repository. Hiding them requires process isolation.

## Scoring

`grade(split,id,{answer,citations,reads})` expects a single label, original citations `{id,quote}` and trusted delivery receipts `{id,content}`. An unabridged current body suffices. Partial deliveries need the exact `updated` value and UTF-16 `offset`. A citation may include `updated` and `readCount`, the number of deliveries available when it was made. Without `readCount`, the evaluator assumes citations were made after all listed reads. Search results and writer-side reads do not establish reader delivery.

- `correct` checks the choice or abstention, ignoring letter case, surrounding spaces and a single final full stop.
- `grounded` requires every evidence group, no unverified citation and no invalid receipt. A quote must occur verbatim in the delivered body and cover the authored passage. Within a group, alternate originals can supply the same fact.
- `strict` requires both and no extra citation. `useful`, `required` and `extra` count distinct groups covered, groups expected and excess citations. `available` counts groups delivered even if omitted from the answer. Exact passages make the rubric reproducible and can penalize a shorter valid quote.
- `consolidation(split,id,bundles)` accepts one list of citations per frozen artifact. `covered` counts prior requirements present anywhere. `joint` counts the most together. `linked` requires all in one artifact, at least two requirements and no invalid source. `preciseLink` additionally requires a complete artifact free of irrelevant or duplicate citations. These measure link coverage. Semantic quality of the generated prose needs independent review.
- `summary(split,runs)` accepts a map from opaque world ID to submission. Report both `strictRate` and `pairRate`. A pair passes only when both decisions pass strictly. Missing runs stay in both denominators. `changed` alone gives no evidence of correctness. Replaying the same answer across both worlds caps accuracy at one half and passes zero pairs.

## Research behind the design

The separation of a blind writer and a later decision follows [What Is This Memory Useful For?](https://arxiv.org/abs/2611.03930). The paired interventions and explicit accounting of actions and costs draw on [MERIT](https://arxiv.org/abs/2609.05441). Revisions and competing evidence follow [MINTEval](https://arxiv.org/abs/2605.18565). Unresolved conflicts and clarification cases draw on [Remember, Verify, or Ask?](https://aclanthology.org/2026.nora-1.2/). Comparing proactive support with direct access to originals tests ideas from [Remember When It Matters](https://arxiv.org/abs/2607.08716) and [The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory). All stories, keys and checks here are original.
