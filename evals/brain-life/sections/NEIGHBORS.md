# Following a search result to another original

This study asks whether a maintained page can improve the existing
`knowledge_recall` lookup. The agent supplies its question once. It
does not need to identify the page. Take the leading search result
only. Require a unique supporting claim in an eligible, short, current
wiki. The first hit must also match the question inside that wiki.
A different claim matching at least two words can nominate an original
absent from the result. Keep the first four reads, the initial search
winner, structural companions and reference codes. Replace at most one
unprotected tail entry. Follow neither the page nor a second match
again. A page is a route. Only opening an original permits citing it.

## Protocol

Use the 548 questions of Seasons, Almanac, Winter and Solstice plus
180 from Ink, Dune and Pool. Combine the original libraries into a
single search space of 599 records on 64 subjects. The dates belong to
different fictional lives. These are competing documents, not a common
timeline. Each arm runs exactly the same lexical searches against the
real gateway indexes. All ordinary connections remain available. Only
the control lacks the ability to check a wiki route. Verify the actual
source receipts and verbatim quoted passages inside the delivered
12,000-character tool result. Alternate execution order by opaque
question ID. Separate absent details from required evidence.

The 728 questions are development material. Before looking at results
on the additional 120 Cirrus and Elm questions, hold the algorithm
fixed. Add their pages to the same 599 distractors. Those questions
have been used before for a different task. Report all gains and losses.
Require nondecreasing complete sets and two-original answers on this
transfer set and no more than one loss. A neutral result does not
establish generalization. Never turn a quality threshold into a CI
assertion.

For the separate reader study, compare every changed batch on the
development questions, including missing details. Neither agent sees
the names of the arms, the key, an earlier reply, a list of expected
records or extra links. Each gets one answer call with exactly its six
delivered originals and the same question and instructions. Require
every necessary source, an exact quote per citation and no stray
citations. Grade meaning and the adequacy of the quotes separately
with shuffled anonymous answers. Report meaningful and strict
answers, transitions, unsupported answers, usage and limitations. A
positive result must improve the strict total and may not add an
invented answer on an absent-detail question. Grade all batches, even
when an earlier answer was already correct.

The design takes the cost of an extra hop from the
[information scent essay](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory),
the idea of following associations from
[DetouR](https://arxiv.org/abs/2611.19967), and the distinction between
related and useful evidence from
[ActionRAG](https://arxiv.org/abs/2610.32752).
[Context as Infrastructure](https://arxiv.org/abs/2610.41172) motivates
testing whether offline knowledge can help a real search path.
These are local adaptations and thresholds. This study does not
reproduce a published system.

## Run

From the repository root in development mode, outside CI, use
`node --import tsx evals/brain-life/sections/neighbors.mts` followed
by `measure`, `transfer` or `dry`. Only `live /absolute/quota-guard`
runs model inference. Capture each JSONL stream separately outside Git.
A start without a completion means the run is incomplete. Never count
an unanswered request as a correct abstention.

## Results

| Single lookup                         |   Existing | Via a topic |
| ------------------------------------- | ---------: | ----------: |
| Development, complete out of 650      |        604 |         612 |
| Including both originals out of 152   |        115 |         121 |
| Required originals present out of 802 |        753 |         761 |
| Extra originals across 728 questions  |      3,615 |       3,607 |
| Delivered bytes                       |  4,444,395 |   4,444,182 |
| Lookup p50 / p95 in ms                | 7.0 / 11.4 |  8.3 / 13.6 |
| Related-record step p95 in ms         |        0.6 |         2.3 |
| Transfer, complete out of 100         |         93 |          96 |
| Including both originals out of 43    |         37 |          40 |
| Transfer delivered bytes              |    725,152 |     724,753 |
| Transfer p50 / p95 in ms              | 8.9 / 14.9 | 10.5 / 19.6 |

Neither comparison lost a complete set. On transfer 39 batches
changed, including five questions without an answer. All three gains
needed two originals. Timestamps, caches and other load affect these
warm local measurements. This is an exchange of one original within a
fixed six-read budget. It adds local work. It does not shorten the
reader's input appreciably.

After adding checks for oversized originals and newly contested
statements, all 848 pairs repeated with identical hashes for both
delivered batches. In this replay p95 went from 12.6 to 16.6 ms on
development and 14.9 to 20.3 ms on transfer. No new model calls were
needed to verify the unchanged inputs.

### What a reader could prove

On development, 116 batches changed. One paired run with
`gpt-6-luna` completed all 232 answer calls. Reviewers saw a question,
the reference answer, original bodies for required and cited IDs and
one reply with its quotes. Shuffle and deduplicate within each of
three blocks of pairs, keeping a pair with one reviewer. Three agents
independently handled different blocks, grading 199 unique replies.
A correct answer has to address all requested details, with no
unsupported additions. The excerpts together must suffice without
borrowing unquoted facts from the surrounding text. This stricter
distinction follows [Citation Failure](https://aclanthology.org/2026.tacl-1.66/)
and [Concise and Sufficient Sub-Sentence Citations](https://aclanthology.org/2026.emnlp-main.1082/).
The counts below exclude the 13 unanswerable pairs.

| 103 answerable changes                                                | Existing | Via a topic | Gained | Lost |
| --------------------------------------------------------------------- | -------: | ----------: | -----: | ---: |
| All required records                                                  |       92 |         100 |      8 |    0 |
| Nonempty answer with exactly the required records and matching quotes |       81 |          92 |     12 |    1 |
| Meaning correct                                                       |       90 |          96 |      9 |    3 |
| Correct with sufficient quotes                                        |       57 |          58 |      8 |    7 |
| Strict, all checks above                                              |       51 |          55 |      9 |    5 |

On the 27 two-record questions, correct answers rose from 18 to 24
and strict answers from 7 to 10, with no losses on either measure.
On the other 76 answerable questions, 72 were correct in each arm,
with three gains and three losses. Each arm declined all 13 missing
details. No quote failed exact matching. The principal remaining
problem was omitting necessary context from an otherwise real quote.

| Reported usage across 116 questions |  Existing | Via a topic |
| ----------------------------------- | --------: | ----------: |
| Uncached input                      |   544,240 |     442,707 |
| Cached input                        |   961,792 |   1,063,296 |
| Output                              |     9,410 |       9,681 |
| Model calls / search requests       | 116 / 116 |   116 / 116 |
| Total model time in seconds         |       458 |         471 |

The result clears the stated threshold. The evidence for better
retrieval is stronger than the evidence for better answers. Nine
strict gains versus five losses is compatible with ordinary variation.
Questions from the same library are related. Each reply had a single
judge, with no estimate of agreement. Reader inputs lack the full chat
prompt, prior turns and freedom to ask for more documents. The change
in cache allocation does not imply a smaller prompt. These trials
measure neither typical frequency nor accuracy on a real owner's data.

### Rechecking the final replacement rule

A wiki could previously replace an already selected strong sixth
record to make room for a different strong one. A duplicate removed
by ordinary ranking could get back into the result through its wiki.
A metadata-only edit could also put a proposed read over the automatic
size limit while leaving the original content revision intact.

Keep every selected strong match. Respect ordinary passage
deduplication for candidates with search snippets. Recheck the
nominated original's size and membership with the live page on
selection and delivery. The first four slots stay protected.
Regression tests reproduce all three problems.

The original paired benchmark used October 3 for search and December
20 for the most recent page snapshot. Some chapters appeared to be in
the future. Use the snapshot clock for both from now on. We also
replaced one flawed absence question after [checking the visible
timestamp](EXCERPTS.md). The replacement changed no other delivered
batch. These are repeats on known cases, including the transfer set.

| Updated lookup                |    Direct | With topic |
| ----------------------------- | --------: | ---------: |
| All necessary records, of 650 |       606 |        613 |
| Both records, of 152          |       116 |        121 |
| Pointers recovered, of 802    |       755 |        762 |
| Bytes, 728 questions          | 4,444,236 |  4,443,925 |
| Transfer complete, of 100     |        92 |         95 |
| Both on transfer, of 43       |        36 |         39 |
| Bytes, 120 questions          |   725,197 |    724,787 |

The new rule kept every previously complete set in both comparisons.
It changed 112 development and 38 transfer batches. The earlier model
scores above apply only to the earlier inputs. Rerun both arms for
every changed development batch. Include the title and visible
timestamp with the body for the blind reader.

### Repeating the reader comparison

On the 112 changed batches, we made 224 fresh model calls. Three
independent graders split the shuffled, anonymous replies. Each of
210 unique items was judged once. Both arms declined all 12 absent
facts. These are the 100 answerable changes only.

| Metric                                                    | Direct | With topic | Gained | Lost |
| --------------------------------------------------------- | -----: | ---------: | -----: | ---: |
| Complete evidence                                         |     90 |         97 |      7 |    0 |
| Answer and exact quotes from exactly the required records |     80 |         89 |     10 |    1 |
| Meaning correct                                           |     86 |         93 |      9 |    2 |
| Correct with sufficient quotes                            |     56 |         59 |      8 |    5 |
| Strict, all of the above                                  |     50 |         55 |      9 |    4 |

A local replay also submitted all 224 replies to the citation tools on
the same ordered six IDs. Every nonempty response received a receipt.
That check establishes the quotes' origin. It cannot establish their
sufficiency. Among 26 two-record questions, correct answers rose
from 16 to 22 and strict results from 7 to 10. Among 74 one-record
questions those changes were 70 to 71 and 43 to 45. Six of seven
newly complete batches turned a wrong answer into a correct one.
The two lost answers both had complete evidence either way. One
omitted the object that had been made. Another confused the material
for a garment with the scraps used in a later repair.

| Usage on 112 questions      |    Direct | With topic |
| --------------------------- | --------: | ---------: |
| Uncached input              |   454,334 |    432,464 |
| Cached input                | 1,000,320 |  1,022,080 |
| Output                      |     9,330 |      9,220 |
| Total model time in seconds |       455 |        443 |

The cost difference in total input was just 110 tokens across all
112 pairs. Cache reuse varied. The gain in complete sets is repeatable
in this library. A claim about average chat quality would require a
different sample, including unchanged results and natural follow-ups.

### If notes arrive out of order

Several rendered timestamps conflicted with the sequence described
inside the stories. The generator had assigned a recording date from
a hash, independent of narrative order. Change only that field in the
122 transfer records and repeat the same 120 lookups. `sequence` puts a
topic's dates in ascending author order, `reverse` reverses them, and
`batch` gives all the records one import date. Use these commands
in place of `transfer`. The original dates and 599 competing records
are left intact in the default benchmark.

All 720 delivered results changed their digest relative to the
original six-record batches. Every ordered ID list stayed the same.
Each run found 92 versus 95 complete sets and 36 versus 39 complete
pairs. That checks retrieval stability under these date changes only.
We did not ask a model to reinterpret the stories under the modified
timestamps. Do not use this comparison to assess event order or
calendar reasoning. For those use the [clocked journeys](../awareness/README.md).
The matched intervention follows [contrast sets](https://aclanthology.org/2020.findings-emnlp.117/).
