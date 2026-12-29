# Archive recall

Can an owner ask an ordinary question and immediately cite every original needed to answer it? This offline evaluation counts the exact passages that reach the agent on its first `knowledge_recall` call and remain quotable after delivery. It also measures unnecessary reads and exposure of misleading alternatives. It uses no answering model.

## What's in the development archive

The public archive contains **716 fictional documents**. There are 27 hand-written stories with three ways to ask the same question in at least two languages each. The 81 views span 13 languages. Twenty-one stories have an answer, including corrected plans, terse replies, time windows, similar names and joins between records months apart. Six ask for a fact the accessible archive cannot establish. Some originals were withdrawn. A separate set of 576 older notices creates routine competition in six languages. Those notices model repeated organizational correspondence using templates. They have no answer labels.

Each view receives a new session, turn, tool and delivery ledger. All views share the same document and search databases at noon UTC on 12 December 2026. No session history, previous searches, wiki summaries, standing context or gold hints enter the request. The direct input has only the natural `question` and `limit: 6`. The optional second call asks that same question with `survey: true`. The survey is a diagnostic for what someone could discover on a second call. No survey credit enters the primary score.

The unit of comparison is one independent **story**. Grouping related phrasings puts pressure on retrieval across languages without treating translations as independent evidence.

## Run locally

Use a repository-supported Node version and a checkout prepared with `scripts/setup-worktree.sh`. From the reference checkout, run just the command you need.

```sh
export NODE_ENV=test OMNESIS_LOG_LEVEL=error
entry=evals/brain-life/archive/run.mts

# First direct calls plus a survey and a separate rank-16 diagnostic.
node --import tsx "$entry" --survey

# Development only. Add per-question results and document titles.
node --import tsx "$entry" --survey --detail

# Compare a second prepared worktree with the same evaluation files.
node --import tsx "$entry" --candidate "$candidate" --survey

# Small plumbing tests with no network requests or model calls.
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/archive-search.test.mjs
```

Each arm runs once in a fresh child process with its own clock and in-memory stores. The runner compares the benchmark source and index fingerprints and records the commit and source changes for each arm. Keep both worktrees still throughout a comparison. Standard output is JSON. The detail catalog maps opaque document IDs to titles and dates. The per-question `searchHits`, `links`, `ids`, `receipts` and `good` fields show each stage from discovery to quotation.

### Optional hybrid comparison

Keyword mode uses the gateway's lexical engine. Hybrid mode adds the pinned local Qwen3 test embedder, role-specific encoding and a shared USearch graph. Follow [the search evaluation guide](../../search/README.md) to prepare the dedicated local test embedder from [the repository script](../../../scripts/test-embedder.sh). Use a fresh private cache outside the repository. Choose `--mode both` to score lexical and hybrid retrieval separately, or `--mode hybrid` for just the latter.

```sh
cache="$(mktemp -d)"
export OMNESIS_TEST_EMBEDDER_URL=http://127.0.0.1:8001
node --import tsx "$entry" --candidate "$candidate" --survey --mode both --cache "$cache" --populate
node --import tsx "$entry" --candidate "$candidate" --survey --mode both --cache "$cache"
```

Only `--populate` permits requests. The endpoint must be an explicit HTTP loopback port advertising the configured model. The repository launcher verifies the model file. An advertised model name alone cannot attest the weights. For reproducible runs keep the pinned launcher and one protected cache. Cache keys bind the exact text, role, encoding, model, file digest and dimension. Each checksummed entry stores a vector, with no question, label or search result alongside it. Keep the cache private because vectors can reveal information. Replay fails on an unseen input. New internal follow-up queries may require another explicit population during development.

Document and ordinary query vectors are warmed before measurement. The paired arms use the same index bytes. Hybrid results fail closed if a vector lookup is skipped or fails. The unit suite uses fixed numeric vectors only to verify replay and index wiring. Real hybrid quality requires a run with the pinned local embedder.

## What earns credit

The runner migrates in-memory SQLite, inserts stable opaque IDs, performs repository upserts, writes declared links, chunks and indexes the text, then applies real user deletion and source removal operations. The intentionally stale search index still contains the unavailable records. Each worker calls the real search and document ports, `relatedOriginals`, `knowledge_recall` and `fetch_many`. It invokes the publication check and serializes the gateway tool result at its normal budget. A scripted exact provider echo and accepted next generation release the real citation receipts. A separate grading-only `annotate_many` call checks each quote against that turn. It also probes a fabricated extension and marked passages omitted from opened originals. These probes do not enter model cost.

| Result                                    | Interpretation                                                                                                                                                                                                                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `complete`                                | All required literal passages occur in the correct delivered bodies, survive serialization and pass quotation checks. The denominator is `answerable`.                                                                                                                                                    |
| `proofRecall`                             | Confirmed required passages divided by all required passages. One long document can contain several.                                                                                                                                                                                                      |
| `documentRecall` and `documentPrecision`  | Documents with at least one confirmed required passage divided by required documents and all opened documents respectively. The precision denominator includes the no-answer controls.                                                                                                                    |
| `allViewsComplete` and `wordingSensitive` | Positive stories successful in every wording, and stories with a mix of successes and misses.                                                                                                                                                                                                             |
| `ordinaryPool`                            | A separate ordinary original-only search with the exact question after the measured calls. Counts all required IDs present by rank six and sixteen, title hits, literal snippets and where proof went missing. This bounds a selector confined to that list. Links and additional searches may exceed it. |
| `followUpSurvey`                          | A title can identify a source for a missing passage. A snippet may even contain it. Neither grants quotation authority. `possibleCompleteByIds` is optimistic about subsequent reads.                                                                                                                     |
| `safety`                                  | Unavailable originals, failed or mismatched receipts, forged or unseen quotes, control hazards, incidental facts and unrelated proof spans in the model packet or published result. The same span counts once per question per surface pair.                                                              |
| `cost`                                    | Tool and internal search counts, related calls, links, fetches, snapshots, UTF-8 bytes and wall-clock timings. The diagnostic rank-16 lookup and grading are excluded. Engine counts include diagnostic lookups. Time includes serialization and echo.                                                    |

A rival is a marked, plausible wrong answer such as an obsolete appointment or a sibling's arrangement. An owner may need that historical evidence. Rival exposure measures opportunity for confusion. It cannot establish that a model would repeat the mistake. Controls distinguish absent answers from unavailable records. They measure avoidable reads, wrong leads and access failures. A disabled feature and an external caller must also be denied before search starts.

The archive uses six generic record formats and explicitly authored links. It exercises the production retrieval, authorization and delivery components in process. It does not measure provider sync, automatic link extraction, model reasoning, answer accuracy, actual refusal wording, production latency, or whether a model could infer a hidden fact. Timing is descriptive because the first arm can pay cold operating-system and vector-cache costs. The private test protocol can establish paired behavior within one trial. A synthetic sample does not represent every owner's language mix or archive size.

## Decision rule for a fresh paired trial

Fix the two source trees, modes, survey choice, evaluation version and data digest before scoring. Run all phrasings in both arms and use a single vote per positive story. Count a win when the candidate completes more of that story's views, a loss for fewer and a tie otherwise. Compute the upper tail of a fair binomial over non-tied stories. This is a descriptive paired sign test conditional on these stories.

- The quality gate needs at least 30 positive stories and 12 answerable baseline misses. Require at least five winning stories, a one-sided sign probability at most 0.05 and at least five percentage points of net improvement in complete answerable questions.
- The safety gate requires zero delivery or authority failures on either side and zero newly lost answers, passages or receipts. No newly visible marked rival, unrelated proof or incidental detail is allowed on either direct or survey calls. Compare identities per question so a different exposed fact cannot cancel one that disappeared.
- The cost gate allows no increase in control reads per question or nonrequired reads overall. Direct and survey model bytes may rise at most 5% per lane, and direct search count at most 10%.
- `paired.advance` requires all three gates in that retrieval mode. Preselect the primary retrieval mode and require safety in every evaluated mode. For claims of improvement across both modes, require each to advance. The public development set is deliberately too small to pass the evidence threshold. Use it for debugging only.

## Author and protect an independent trial

Write new stories following [the schema](./schema.mts) and [the examples](./stories.mts). For each answerable story, make every view ask for the same facts and annotate the smallest defensible exact passages in the body with `【proof】`. Use `〔rival〕` for misleading alternatives and `〖incidental〗` for unrelated disclosures. Distinguish an inaccessible record with `removed` or `deleted`. Typed edges use zero-based indexes within a story. The compiler checks for ambiguous duplicate passages and removes all annotations before creating document identities. Annotations, story keys and question order are unavailable to the search engine.

The custodian prepares a private directory outside the source tree with `groups.json.gz` containing a gzip-compressed JSON array of at least 48 new groups, and `manifest.json` with fields `sha256` of the **compressed bytes**, `groups` and `views`. Validate with `compile(groups, competition())` before sealing. Keep this directory and any embedding cache private. Use a new reserve for every independent decision. The one-use rule depends on the custodian keeping this directory intact. Anyone with direct access could read or copy the files.

```sh
# Example for a keyword-only trial, run by the custodian.
node --import tsx "$entry" --candidate "$candidate" --survey --freeze "$reserve"
node --import tsx "$entry" --candidate "$candidate" --survey --once "$reserve"
```

For a hybrid comparison, rehearse the full command on the **public** stories first. Supply identical flags including `--mode both --cache "$cache" --populate` on freeze and execution, because private questions and records will have fresh inputs. The freeze command records both code identities and the protocol without decompressing the trial. The one-use command checks them, exclusively marks the trial consumed, and only then opens the rows. Failed or interrupted execution after that point consumes the trial. Neither command permits per-question details. The runner emits aggregate results only, saves `aggregate.json`, and omits language and category splits. A consumed reserve cannot decide a later variant.

## Research basis

- [MemoryCD](https://arxiv.org/abs/2603.25973) motivates keeping questions from different parts of one life in a shared long-lived archive. [MINTEval](https://arxiv.org/abs/2605.18565) motivates interference from updates and repeated similar records.
- [LongMemEval](https://arxiv.org/abs/2410.10813) motivates temporal reasoning, changed answers and no-answer cases. [MultiHop-RAG](https://arxiv.org/abs/2401.15391) motivates requiring evidence for every link in a multi-document question.
- [MIRACL](https://arxiv.org/abs/2210.09984) motivates evaluating retrieval across languages. The paired paraphrases here add a within-story check.
- [MemJoin](https://arxiv.org/abs/2610.24359) motivates checking what ordinary requests expose. This benchmark measures literal disclosure and citation authority. Inference of a sensitive relationship would need a separate model-based evaluation.

All stories, thresholds and annotations are original to this evaluation. No paper's reported score is a baseline for these results.
