# Finding evidence across disconnected originals

A booking can name a club, the club can issue a collection code and the collection slip can carry the password. A question about the booking can omit both the club and the code. This replay measures whether one owner `knowledge_recall` delivers the whole chain under a fixed read budget.

Run from the repository root with the normal development dependencies.

```sh
OMNESIS_RUNTIME_MODE=test OMNESIS_TELEMETRY=off node --import tsx evals/brain-life/bridges.mts
```

The script emits one JSON line per budget. Add `--detail` for per-question comparisons. Each row gives the category, case, baseline and revised selection, then the number of records in the proposed path. In a selection, `+0` means the first required record came from a normal search and `*1` means the second was outside every returned search list. A minus sign indicates an authored distractor. A dot marks an unjudged record. The two views of each fork share an identifier.

## What runs

- Each disposable database contains 812 fictional originals from six channels. The 160 existing narratives supply 640 of them. The remaining 172 belong to 38 new stories. Separate worlds keep document identities, channels, times and search budgets fixed as text changes.
- Both arms use the production indexer, rebuilt lexical ranker, search pipeline, gateway search and document ports, owner tool, related-original lookup, batch fetch and citation receipts. The search and recall clocks use 3 October 2026. No embedder, model, running gateway, wiki, prebuilt link or account is involved. The reader runs in process for timing. A separate worker test checks transport and source removal.
- The baseline asks for structural links without a direct question. It retains reference lookups from titles and ordinary ranking. The other arm can use the question in the local reader to find a missing premise. The script alternates arm order and rejects a comparison if the queries or their candidate sets diverge.
- A required record counts only when its literal passage is visible and the delivered body agrees with its versioned read receipt. All required records must be present to complete a case. A distractor can still be present in a complete case. These are evidence availability measurements. They cannot tell whether an agent would answer correctly.
- The separate work replay counts local title ranges, potential source searches, returned IDs, content lookups and bytes. `sourceSlots` is an upper bound because a range can stop early. The script rejects a breach of the lookup or byte caps. Timings exclude setup, work instrumentation, worker scheduling and inference.

## Development comparison

The 138 views reuse stories. The same labels helped develop the selector. Counts are descriptive and the views are dependent. The smaller budgets expose tradeoffs that a larger result list can hide.

| Required evidence delivered                              |   Views | Three reads |  Four reads |   Six reads |
| -------------------------------------------------------- | ------: | ----------: | ----------: | ----------: |
| Two records                                              |       6 |       0 → 5 |       2 → 5 |       4 → 5 |
| Three records                                            |       6 |       0 → 0 |       0 → 3 |       1 → 5 |
| Different details in the middle and last records         |       4 |       0 → 0 |       0 → 4 |       1 → 4 |
| Long chains, unmarked labels and vocabulary changes      |       4 |       0 → 0 |       1 → 1 |       1 → 1 |
| Filed or forwarded titles                                |      12 |       0 → 5 |       2 → 6 |       5 → 7 |
| Additional language and format cases                     |       6 |       0 → 3 |       2 → 4 |       4 → 6 |
| Two questions with alternate facts                       |       4 |       0 → 2 |       1 → 4 |       2 → 4 |
| **All positive views**                                   |  **42** |  **0 → 15** |  **8 → 27** | **18 → 32** |
| Negative controls with an explicit source of uncertainty |      22 |     21 → 21 |     22 → 22 |     22 → 22 |
| Existing development questions                           |      74 |     25 → 25 |     31 → 31 |     41 → 41 |
| **All views**                                            | **138** | **46 → 61** | **61 → 80** | **81 → 95** |

Each fork changes one clue in one original while keeping both possible destinations in the index. With four reads, the baseline solved neither fork in both worlds. The revised system solved both and excluded the wrong branch in both worlds. With six reads, one pair also surfaced the alternative. The default six-read packets still contained 153 labelled distractors overall, down from 160. All 17 newly selected records carried required evidence, including eight outside every ordinary result list. None of the 74 existing questions or 22 negative controls changed selection.

At six reads, both arms performed 249 ordinary searches, opened 824 records and delivered about 90,000 body characters across the 138 views. The new reader made 68 prefix queries and inspected 22,123 body bytes across 254 local lookups. The largest single call read five short bodies. One warm in-memory run measured median and 95th-percentile related lookup times of 0.37 and 0.44 ms for the baseline, 0.46 and 1.07 ms with the new step. A real disk, larger corpus and queue can differ substantially.

An earlier version treated a name near the end of a sentence as a strong link. It proposed unrelated records on all four later caution cases. Another version stopped at the first matching word and lost two required records in the four-read split cases. The current selector asks for additional evidence behind ordinary names, values distinct missing terms across the whole chain and leaves the strongest direct match in place. That last protection prevents some three-record chains fitting at three reads.

## Design references

[The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory) motivates the short route from a clue to an original. [MERA](https://arxiv.org/abs/2609.37443) and [BridgeRAG](https://arxiv.org/abs/2604.03384) motivate conditioning further retrieval on what was found. [Coverage-aware context construction](https://arxiv.org/abs/2610.40314) motivates rewarding new information. [JointCore](https://arxiv.org/abs/2610.23266) motivates evaluating sets when individual records are insufficient. This implementation uses exact labels, distinct question terms and a bounded local search. The measured costs cover this deterministic adaptation.
