# Cross-episode consolidation study

Can a small, reusable connection between two past episodes save a later reader a search? The frozen [morning study](../sleep-run.mts) indexes one arrival batch at a time. This extension asks a second writer to compare records from different dates in a mixed timeline. It measures how often a reader can reconstruct the complete proof with just four historical records. This is an offline experiment with fictional data. It changes no gateway behavior.

A useful example would be an earlier rule for lending equipment and a later exception for fragile objects, recorded in different conversations. A later question could use entirely different vocabulary. A learned cue can suggest opening both originals. The reader still has to decide whether the exception applies.

The design follows the information-scent argument in [The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory), connected notes in [A-MEM](https://arxiv.org/abs/2502.12110) and evidence-guided retrieval in [MERA](https://arxiv.org/abs/2609.37443). The weights, cutoffs and algorithms below are study choices. These sources motivate the hypotheses and do not establish their effectiveness here.

## What happens before anyone asks

1. Replay one target timeline and the same fixed variant of every other stream used by v2. Never include the target's counterfactual. Remove and replace records at their actual arrival. Earlier decisions from other streams become ordinary history. No current-day document enters offline work for its own decision. The writer receives no question, options from that decision, score, target marker, family identifier or retrieval rank.
2. Close UTC periods of 28 days aligned to the Unix epoch. A decision cannot trigger a special partial period. Use only records active at that close. Each newly written revision can point to an earlier observation from a different day. Co-arrivals alone are insufficient. A v2 note becomes usable the day after its batch, so a final-day arrival contributes raw text only at its first close.
3. Compare the new record with all older active originals using the [pair selector](pairing.mts). Its four equally weighted signals are affinity between two scoped descriptions, affinity between two possible future uses, the stronger match of either trigger to the other original, and the stronger match of either exception to the other possible use. The last term actively searches for changes of scope. An apparent contradiction can be worth checking. With no validated single-record cue, every view for that item is its raw embedding.
4. Discount broad matches. For similarity `s`, use half `s` plus half `2s - left - right`, where the local terms are the means of the top three similarities floored at zero for that endpoint on each side. This adapts [cross-domain similarity local scaling](https://arxiv.org/pdf/1710.04087#page=4) to a chronological candidate set. Take at most six positive nominations, one per fresh original and at most two per endpoint. These are opportunities for comparison. The writer can reject all six.
5. The [writer](author.mts) receives chronologically ordered raw pairs. A proposed link must point to a valid pair and copy a continuous, exact body quote from each endpoint. It classifies the relationship as complementary, limiting or conflicting, then supplies a future use and a near miss. Invalid replies earn no links. The two quotes verify provenance. They cannot certify entailment or completeness.
6. Revalidate every witness at decision time. The version includes the source ID, title, creation and update times, and full body. A prior cue also depends on every original in its writer batch. Replay the original nominations after dropping superseded dependencies. A procedural link must have existed both then and now. An assisted link additionally requires its **entire ordered comparison packet** to survive, because the writer saw every comparison. Changed nominations retire the packet. A promoted replacement cannot inherit old work.

The last two rules address the update failures studied in [Useful Memories Become Faulty When Continuously Updated by LLMs](https://arxiv.org/abs/2605.12978) and the distinction between retrieving a note and deciding whether it applies in [RaMem](https://arxiv.org/abs/2606.22844). A shared cache stores numerical features. Membership in the cache never determines visibility.

## What the reader sees

Every policy starts with v2's current slate and the same question. Capped policies add four complete historical originals. The final rows are ordered by date and ordinary source order. The identical v2 reader sees none of the proposed links, classifications, scores, model-generated hypotheses or selected spans.

The [routing algorithm](route.mts) rewards an entire pair only when both witnesses fit. It keeps the first individual result, considers up to eight pair bonuses and solves exactly over disjoint subsets of that shortlist. It fills other slots in baseline order. An individual earns one over the square root of its one-based rank. An endpoint can earn a pair bonus only once. This is a bounded approximation to joint evidence selection inspired by [JointCore](https://arxiv.org/abs/2610.23266).

A normal pair must have a top-eight seed. To avoid bringing in a generic neighbour, the calibrated bonus uses the weaker endpoint's best rank across v2's original, activity, hybrid, positive, dream and contrast rankings. This is a best-rank statistic, distinct from the summed votes studied in [Reciprocal Rank Fusion](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf). A writer cue also requires positive similarity and a positive margin over its own exception. Standardize the two scores within the active set. Where there are too few distinct links, use bounded absolute scores. Only a strong cue can activate two originals absent from the individual shortlist.

| Policy     | Retrieval inputs                                            | Scored reader decision |
| ---------- | ----------------------------------------------------------- | ---------------------- |
| `terms`    | v2 question words                                           | Local proof coverage   |
| `context`  | Question and current activity words                         | Local proof coverage   |
| `sparse`   | Context plus raw word-overlap pairs, no learned features    | Local proof coverage   |
| `hybrid`   | v2 lexical and semantic retrieval                           | Original v2            |
| `contrast` | v2 single-record cues including exceptions                  | Original v2            |
| `all`      | Every current original, uncapped                            | Original v2            |
| `naive`    | Contrast plus uncalibrated topical links                    | Local proof coverage   |
| `paired`   | Contrast plus calibrated procedural links, no second writer | Reuse or new           |
| `filtered` | Only writer-approved links, with cue scores disabled        | Local proof coverage   |
| `linked`   | Approved links with joint use and exception cues            | Reuse or new           |
| `shuffled` | Approved links with mismatched earlier partners             | Reuse or new           |

The [partner control](route.mts) applies degree-preserving switches within the same surviving history, inspired by [fixed-degree graph controls](https://arxiv.org/abs/0912.0685). It exchanges earlier endpoints, favouring similar dates, while preserving direction, endpoint frequencies, later endpoint, strength and cue signal. It excludes existing nominations, duplicates and impossible chronology. Eligibility and rank can change. Unswappable links stay in place. The deterministic comparison cannot support claims about uniform random graphs. Inspect both swap count and changed reader deliveries before attributing a result to the learned relationship.

## How to interpret a report

The split contains matched alternative histories. Report both individual and twin outcomes. A reader who chooses the same option regardless of the changing fact should fail a twin even when one choice was lucky. [MERIT](https://arxiv.org/abs/2609.05441), [MINTEval](https://arxiv.org/abs/2605.18565) and [What Is This Memory Useful For?](https://arxiv.org/abs/2611.03930) motivate measuring the downstream decision, interference and cost with the writer blind to the task.

- **Primary comparison.** Compare `linked` against `contrast` on strict decisions at width four, then both-strict twins. Check `paired` for the value of extra generation, `shuffled` for the value of the connection, and `all` for the reader's ability to use a much larger context. Inspect gains and losses, coverage, identical inputs and missing attempts together. The 16 pairs share distractors. Small differences are descriptive.
- **Evidence.** Widths 2, 3, 4 and 6 measure reach without extra reader calls. Count each required independent witness once. Measure historical precision and recall after subtracting the fixed slate. A different stream still costs a read. The `paired` pool survives per edge. The `eligible` pool also survives whole-packet cancellation. `linked` counts accepted originals and `quoted` checks the exact two writer spans. `onePairOpportunity` is a post-hoc diagnostic asking whether forcing the best single pair and filling other slots in baseline order could help. It is never a ranking input.
- **Decisions.** Strict means the right answer with complete current proof, every necessary quote and no extra or invalid citation. Separate a supported request for clarification (`UNKNOWN`) from an unsupported guess and an unnecessary refusal despite full proof. [Remember, Verify, or Ask?](https://aclanthology.org/2026.nora-1.2/) motivates this separation. `citationErrors` distinguishes a wrong index, a nonverbatim span and an exact quote from the wrong stream. This closed-set decision task does not measure the wording of a follow-up question.
- **Cost.** The physical ledger counts each distinct model request once. The writer report counts distinct accepted links in that ledger. Evidence counts repeat active links in each observer's history. Per-policy reader costs expand shared decisions. Logical writer costs expand each observer's actual prefix including later withdrawals. Pooled cost reflects reuse in this study. Break-even estimates how many repetitions of the same frozen workload would cover the writing tokens through shorter reads. It counts cached input once, adds output tokens and withholds the estimate on failures or absent meters. Actual prices and future production traffic require separate measurements. Local encoder counters, serialized cue bytes and replay, nomination and routing milliseconds are separate. The times cover all relevant observers and controls in this process, excluding provider calls.

Development includes comparisons of local scaling, direct word overlap, trigger alignment, exception matching and nomination widths. Freeze the final protocol before a blind run. A development preview using only surviving records leaves out historical competition and is unsuitable for final measurement. The manual study checks the whole historical inventory and refuses missing vectors.

## Reproduce with private scratch storage

Use the same frozen checkout, local synthetic embedding service, model profile and executable quota guard as the [original study](../sleep-run.mts). Supply distinct canonical absolute paths outside the checkout. Keep the original ledgers and cache in place. `NIGHTS` and `ANSWERS` point to the original completed v2 captures. `BASE` is the original v2 vector store. `VECTORS`, `WRITES` and `READS` are fresh paths for the extension. Their parent directories must exist. Never put real data in these lanes.

```sh
S=dev
study=evals/brain-life/consolidate-run.mts

node --import tsx "$study" encode-history report "$S" "$NIGHTS" "$VECTORS"
node --import tsx "$study" preview report dev "$NIGHTS" "$VECTORS" "$BASE"

node --import tsx "$study" write dry "$S" "$NIGHTS" "$VECTORS" "$WRITES"
node --import tsx "$study" write live "$S" "$NIGHTS" "$VECTORS" "$WRITES" "$GUARD" 8
node --import tsx "$study" write report "$S" "$NIGHTS" "$VECTORS" "$WRITES"

node --import tsx "$study" encode-links report "$S" "$NIGHTS" "$VECTORS" "$WRITES"
node --import tsx "$study" rank report dev "$NIGHTS" "$VECTORS" "$WRITES" "$BASE"

node --import tsx "$study" answer dry "$S" "$NIGHTS" "$VECTORS" "$WRITES" "$BASE" "$ANSWERS" "$READS"
node --import tsx "$study" answer live "$S" "$NIGHTS" "$VECTORS" "$WRITES" "$BASE" "$ANSWERS" "$READS" "$GUARD" 8
node --import tsx "$study" answer report "$S" "$NIGHTS" "$VECTORS" "$WRITES" "$BASE" "$ANSWERS" "$READS"
```

The two encoder stages use only the isolated loopback encoder. The two `live` stages are manual paid operations. Dry creates a new sealed plan once. Each live invocation processes at most the requested number of unreserved packets, from 1 to 64. Repeat the same live command under the same guard until started equals assigned. A failed or interrupted reservation remains in the denominator, with any known usage. The write and answer reports never send a model request. A wholly reused roster needs only dry and report.

The extension rebuilds all v2 packets before opening their answer ledger. It verifies the split, source fingerprint, model and guard stamps, ledger seals, complete reservation roster and exact system, input and schema bytes. Prior failures are reused as failures. New identical packets also share one call. An empty new roster still has a sealed manifest. Changing the code, roster, upstream receipts or vector bytes invalidates dependent plans.

For `holdout`, use the corresponding frozen v2 paths and fresh extension directories. Omit `preview` and `rank`, which accept development only. Scores appear only on an answer report after every decision has a reservation. Reports expose aggregates and fingerprints. Do not publish individual receipts, scratch storage or answer keys. Automated tests inject scripted capabilities and never invoke the encoder or any model.
