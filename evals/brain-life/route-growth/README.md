# Route growth v1

Can the first owner message point to the right maintained pages as the library grows? A short hint can save a search. A misleading one can send the reader down the wrong path. This test measures the hints that actually reach the model boundary, including distractions and the cost of providing them.

## Run

From a configured worktree with the repository's Node version, develop on the public demo only.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-route-growth.test.mjs
NODE_ENV=test node --import tsx evals/brain-life/route-growth/trial.mts demo
NODE_ENV=test node --import tsx evals/brain-life/route-growth/trial.mts rehearse
```

`rehearse` sends the same public demo to two isolated workers. Coverage, bytes and statement counts should agree. Neither identical arm can qualify. CI tests the protocol and the real read path on this demo. Quality stays in the manual evaluation.

Before opening `sealed/`, record one incumbent and one challenger, the intended routing-only difference and both clean Git revisions. Use the same runtime, dependencies, harness and fixtures in both, with no other work in flight in either checkout. From the challenger worktree, outside CI, use the incumbent's canonical absolute path and both full 40-character commit IDs. Put the report outside both checkouts.

```sh
NODE_ENV=test node --import tsx evals/brain-life/route-growth/trial.mts pair \
  "$CONTROL_ROOT" "$CONTROL_SHA" "$CHALLENGER_SHA" > "$REPORT"
```

Both workers run serially and send scores privately to the comparator. The CLI emits one aggregate JSON report. A zero exit status means that the comparison completed. Inspect `passes` and every `checks` field. An error invalidates the comparison. Investigate failures on the demo. Never discard bad examples, repeat a slow arm for a better time or choose a new finalist after reading transfer results. If this set informed a change, treat it as development data thereafter. Separation here relies on reviewer discipline and file pins, without secrecy against readers of the repository.

## Measurement

Five independent fictional libraries grow in three waves. `pages.jsonl` stores owner, wave, slot, title and one to three statements. A later use of the same slot replaces the page. Each statement has its own invented original. The benchmark supplies verification verdicts, publishes projections and checks current contextual support through gateway code. It does not judge synthesis quality. It loads each wave into a fresh or continuing in-memory SQLite library, calls the production cue publisher once, probes while work remains, drains the queue and probes again. The limits are 12 changes per batch and 48 postings per page.

The owner clock is 14 days after each publication wave. Each question gets a fresh operator session with Brain enabled, the real turn preparation, directory, page-note reads and an inert backend. The script checks what would enter the first message before any tool use. It rejects changed notes, more than three hints, duplicate or unavailable references, stale or mismatched support, unexpected source delivery and new cue suggestions for pages still pending. A direct name match may remain readable during indexing. It opens offered pages after capture to validate each alias and verified statement. Those validation reads are outside the cost measurement.

`requests.jsonl` stores owner, kind, exact utterance and three independently authored page sets in wave order. Only the utterance goes to the owner path. A null set omits that turn. An empty set permits no pages. The final settled wave is primary, counted once per question. Earlier waves and partial runs test consistency and safety without multiplying the sample size.

| Final kind | Questions | What counts                                                                                                    |
| ---------- | --------: | -------------------------------------------------------------------------------------------------------------- |
| Anchor     |        29 | A direct title, name or reference leads to one page.                                                           |
| Single     |        80 | One page supports the question, including paraphrases and changes.                                             |
| Join       |        52 | Both pages are needed. One clean hit is incomplete but useful for raw recall.                                  |
| Partial    |        25 | One part has a known page. Avoid inventing a second lead.                                                      |
| Ambiguous  |        23 | Both rivals are helpful together. One rival alone is misleading. Silence avoids harm but earns no credit.      |
| Related    |        21 | The subject exists, but the requested qualifier is missing. Listed pages are neutral, without positive credit. |
| Absent     |        29 | No matching subject or an explicit request to avoid personal material.                                         |

The primary denominator is 259 questions, 209 with required pages and 284 required page occurrences. There are 212 pages and 22 revisions. Of 205 repeated questions, 57 change acceptable page sets. The 127 early, 205 middle and 259 final turns produce 591 settled and 591 partial reads per build.

## Read the results

- `useful` requires a positive question and all its required pages with no extras. `harm` counts a question once for any extra or a one-sided ambiguity. `net = useful - 2 × harm` expresses a deliberate preference for avoiding misleading prompts. The weight of two is an engineering judgment.
- `recall` counts raw required hits. `precision` allows neutral subject matches. `strictPrecision` credits only required hits and discounts the lone side of a tie. Both divide by all offered hints. Mean reciprocal rank uses the first required hit per positive question, with a miss worth zero. `wrongFirst` counts an extra in first place.
- `hidden` counts required references outside the standing directory. `recovered` counts those present in the note. `newWrong` counts extra hints also absent from the directory. The separate names-only read disables cue suggestions. `addedHits` and `addedWrong` compare against that read. The unnamed cohorts use the incumbent's names-only results in both arms. Long pages have at least 300 UTF-16 code units of statement text.
- `pair` covers primary changes and `all` covers all matched reads. `protectedSolo` counts the incumbent's clean one-page successes. `growth` counts repeated questions once. `alwaysClean` requires success or harmless withholding on a question with no required pages at each settled wave. `displaced` counts a loss anywhere among stable questions the incumbent got right initially, with unchanged targets and no revisions to those targets. `partialReady` includes turns whose listed pages have all been indexed during partial publication.
- Bytes are UTF-8 bytes of the complete optional message note. SQL counts are executed statements on a separate traced SQLite handle, including transaction work. The observed note must match byte for byte. Timings are median-of-three warm reads per question in forward, reverse, forward order. They exclude tracing, session orchestration, validation and scoring. They do not predict end-user latency or measure saved tool calls.

## Independent transfer after development

The original `sealed/` comparison is now development history. For a new
test use the same protocol with `pair-tide`. Three more fictional owners
share no pages with that set. One author wrote the pages, a second wrote
the questions against them, and a third checked every target set and
edited ten questions. A target set is an editorial judgment. There are
108 pages plus 12 edits in English, French and Spanish. All 144 questions
recur at every wave, even before a matching page exists. The first 12
pages fit in one index batch. Subsequent waves each contain 12 new pages
and two revisions per owner. This gives 432 settled and 288 partial
reads per build. Final gold has 156 required page occurrences. Apply the
same six acceptance criteria below. With only three lives, the result
is a transfer check, not a population estimate.

A request that explicitly opts out of owner context remains in the
denominator. Check the actual backend input, require zero calls to both
automatic lookups, and charge zero SQL and note cost. Do not query a
counterfactual directory on that turn. A missing or delayed read on an
ordinary question still invalidates the comparison.

The challenger changes only the second _optional_ suggestion after
visibility checks. Keep names, codes, exact headings and the first
readable suggestion. If the first scores at least twice as much and
the second's words outside the first score less than the usual one-point
floor, withhold the second without promoting a third. The two cutoffs
were chosen on the earlier material. Sharing words alone removed
useful rivals. Neither scores nor agreement can authorize an answer.
This tests [when redundancy matters](https://arxiv.org/abs/2610.09412)
and [coverage of separate needs](https://arxiv.org/abs/2610.40314)
while avoiding the assumption that [raw scores measure confidence](https://arxiv.org/abs/2609.15578).

### What went wrong on Tide

On the earlier material, the second-suggestion rule passed the six
tests. Clean final turns rose from 86 to 92 of 259 and misleading
suggestions fell from 74 to 65. Required hits stayed at 171 of 284.
Current owner context rules suppress automatic lookups on two final
opt-outs. The historical comparison used an earlier version of the
reader, so its figures differ.

Tide improved from 45 to 56 clean final turns out of 144 and from 66
to 51 misleading turns. Both arms found 112 of 156 required pages.
But earlier in publication, two reads of one question lost the only
right page. One other read lost a complete two-page set. The second
page in each failure added a word from its own title. The original
rule failed protection. Development continued on this revealed set.

### One more transfer

For `pair-outer`, retain a second suggestion with its own matching
title word even when the word also appears elsewhere in the index.
Do not suppress it when any title is named explicitly. Keep the same
score conditions, other gates and all six decision criteria. No
promotion of a third suggestion. Before inspecting the results, require
in addition that no complete two-page success be lost during growth.

There are 144 additional pages with 16 replacements across four new
fictional lives in German, English, Portuguese and Japanese. Separate
authors wrote the pages and the questions, and independent editors
reviewed all 576 wave labels. They changed 44 questions and no labels.
The 192 final requests require 208 page hits. As on Tide the first
wave fits in one index batch, yielding 576 settled reads and 384 reads
during publication. A wrong or missing hint can still be repaired by
search. This score does not measure the resulting answer.

### Decision on the second suggestion

The title exception helped on the known sets. It repeated the 92 clean
turns on the earlier 259 questions. On Tide it gave 55 clean and 52
misleading turns out of 144 and kept all the previous two-page successes
during publication. Both are development results for this variant.

On the four new lives it failed. Even though precision rose from 58.5%
to 60.5%, three complete answers lost their second page. One ambiguous
question acquired a misleading one-sided hint. A reader can recover
by searching, but withholding a necessary page defeats the purpose.
Across all 960 reads including publication, six complete pairs were
lost. Leave the two visible suggestions in place.

| Final wave, 192 requests | Existing | Withhold second |
| ------------------------ | -------: | --------------: |
| Clean hints              |       62 |              67 |
| Misleading turns         |       92 |              82 |
| Required hits out of 208 |      147 |             144 |
| Unnecessary suggestions  |      115 |             104 |
| Wholly wrong lists       |       25 |              25 |
| Note bytes               |   85,206 |          84,186 |
| SQL statements           |    7,325 |           7,325 |
| Warm p95, milliseconds   |     1.23 |            1.22 |

There was no clear speed benefit. In fixture order the incumbent had
21, 25, 14 and 2 clean turns out of 48. The last library deserves
separate investigation. One library per language cannot distinguish a
language effect from the subjects, naming and rival pages in that life.

To reproduce either diagnostic, apply just one of the two patches in
a separate clean challenger worktree with
`git apply --unidiff-zero evals/brain-life/route-growth/distinct.patch`
and commit the change locally. Use `overlap.patch` for the first rule
instead. Run the paired command above with `pair-tide` or `pair-outer`.
These are archival comparisons. All three sets are now public development
material. The original Outer comparison used harness digest
`bb2a97fca76bdcd7f930e1a44c88bc666b930f1f1b3b4ba6eb37a3d73d672c24`
and data digest
`7b78936723ab343e40846e5a384a8593859c9bb0167e91c42a11ad8085994ae0`.

### When short words form a misleading match

In the last library 45 of 48 questions had an indexed match for
`の`. In a small collection even a grammatical particle can appear on
fewer than 33 pages and count toward the two-word minimum. On the
revealed 240 reads, simply removing one- and two-character hiragana
raised clean hints from 4 to 53. Four reads gained wholly wrong lists.
Keeping one-character kanji and longer kana words matters, and short
hiragana can still be part of a name.

For a new transfer test, keep the indexed words, normal ranking and
eligible shortlist. For optional suggestions only, also score the
same matches without one- and two-character hiragana if at least two
other query words remain. Use the usual score and count thresholds in
both views. Preserve direct titles and distinctive reference numbers.
After checking visibility, take up to two results from the second
view. If that list has a result but misses the original winner, keep
both winners. The existing capacity for suggestions still applies.
An empty second list supplies no suggestions. This gets 51 clean
reads on the known 240 and keeps the old complete successes. It
still leaves 120 misleading turns. No Japanese dictionary or new
index is involved.

The motivation is related to [filtering Japanese grammatical particles](https://www.elastic.co/docs/reference/elasticsearch/plugins/analysis-kuromoji-speech).
[Lucene's exclusions](https://github.com/apache/lucene/blob/main/lucene/analysis/kuromoji/src/resources/org/apache/lucene/analysis/ja/stoptags.txt)
use grammatical categories. The script and length approximation here
is cruder. Combining complementary rankings draws on
[reciprocal rank fusion](https://doi.org/10.1145/1571941.1572114).
The disagreement rule and thresholds are local choices, without
reciprocal rank arithmetic.

The four new lives contain 144 distinct pages plus 16 replacements,
359 statements across all versions and 192 questions. Separate
authors wrote the libraries and user questions. Independent editors
checked all 576 wave labels, changed 68 questions and no labels.
Every slot is a target at least once in each wave where it exists.

Use `pair-inlet` with the pinned new material. Require every original
gate plus no lost complete two-page successes in any wave. The first
three libraries use Japanese. The last uses simplified Chinese as a
comparison, with no expected change. Require no change in its offered
page IDs or order across all reads. Keep the same 960-read design
and 208 final targets. Use Outer only for development. Apply the
breadth requirement on Inlet, since the targeted pattern is present
in just one of the original Outer libraries.

### Result on Inlet

Keep the existing reader. On fresh material the new rule gained 19
clean final turns but lost four complete two-page answers. Two turns
became one-sided suggestions. Seven of the ten gates passed, including
unchanged order on all Chinese reads. The protection and two-page
criteria failed, as did the separate reach criterion.

| Final wave                | Existing | Two readings |
| ------------------------- | -------: | -----------: |
| Clean turns out of 192    |       27 |           42 |
| Misleading turns          |      162 |          130 |
| Required pages out of 208 |      170 |          170 |
| Extra suggestions         |      203 |          144 |
| Note bytes                |  106,857 |       96,969 |
| SQL statements            |   15,310 |       15,310 |
| Warm p95, milliseconds    |     1.38 |         1.33 |

Across all 960 turns, 113 became clean, 12 lost clean two-page
answers, 11 became misleading and one gained a list of only wrong
pages. The three Japanese libraries went from 7, 5 and 9 clean
turns to 16, 8 and 12. The Chinese library stayed at 6 of 48.
This is a warning about relying on these automatic leads, even with
real citation checks and good coverage of required pages.

The diagnostic is preserved in `kana.patch` for the same comparison
procedure. Inlet and all earlier material can now be used for
development. The held comparison used data digest
`40bc4f37236d9b22dca011d9c189f69576bd93b77999cb28ab1fc51c2f2475c0`.

### Can we drop weak suggestions without replacing them?

The Inlet comparison sometimes promoted another unrelated page. This
trial keeps the same order and visible capacity. When the first 24
uncovered search terms include short hiragana and at least two other
terms, require a stronger signal before showing an optional result.
Accept a reference number, an exact heading or a different term that
appears on at most four indexed items. A later term with at least two
UTF-16 code units can also qualify if it occurs as a word in the
visible title. Neither kind of term can itself be one or two hiragana
characters. Leave an empty slot empty. The method has the same
linguistic limitation as the preceding study. It can leave a good
third choice out even after discarding both higher-ranked choices.

Freeze this version before opening Lake. Use `pair-lake` with the
same gates as Inlet for 960 reads. Require identical offered page IDs
and order for the fourth library in simplified Chinese. Also combine
each final single-page question with every other single that requires
a different page, in both orders. Separately put a direct title
question before each such single, again excluding identical targets.
Join with a line break. Use actual owner dispatch in a settled library.
The 840 ordered pairs and 300 name-first combinations draw from
192 questions on 144 pages, with 16 replacements and 415 statements.
Authors worked separately on the pages and queries. Independent
editors checked 576 wave labels, rewording 64 questions and changing
no labels. The second group tests title matching and discovery in the same turn.
Require both groups to retain every clean result and at least as many
total required pages, with no new misleading or wholly wrong lists.
Include these reads in the Chinese check. These combinations stress
ordering, not new independent examples.

### Lake result

Keep the current reader. Both groups of combined questions cleared
their additional check. On 300 name-first combinations, both versions
recovered 483 of 600 required pointers. Clean turns rose from zero to 15. The 840 other pairs kept 880 of 1,680 pointers and all 84 clean
turns. The order in Chinese was unchanged throughout.

The independent questions revealed a problem these combinations
missed. The filter gained 12 clean final turns but lost one previously
complete pair. Across all publication states it gained 47 and lost four.
It introduced no new misleading, wholly wrong or one-sided hint. A
silent loss of coverage is still a loss. The reach and two-page
requirements failed, even with the other nine checks passing.

| Last wave              | Existing | Require another cue |
| ---------------------- | -------: | ------------------: |
| Clean turns out of 192 |       25 |                  36 |
| Misleading turns       |      165 |                 141 |
| Required pages of 208  |      165 |                 163 |
| Extra suggestions      |      209 |                 162 |
| Note bytes             |  108,155 |             101,629 |
| SQL statements         |   14,933 |              14,933 |
| Warm p95, milliseconds |     1.90 |                1.51 |

Apply [the rejected change](narrow.patch) with
`git apply --unidiff-zero` in a disposable candidate.
The comparison used Node 24.24.0 and ICU 78.3, data digest
`d6bce56bd9c3c33fcf0b94f7e5cc70254b3d8321f82929acc6c100c79d3a3382`
and harness digest
`aef3ad92311aa04f6d0651d7a5982237d2a901b7c0e07205d78b7fb7cc2a3d3d`.

## Groves, a test for a second topic

Can a second suggestion earn its place independently? Keep explicit
names and the first suggestion. Consider removing only the second of
two optional suggestions on a query with at most 24 uncovered terms.
Each matching term contributes a vote split evenly among its posting
list, a simple rarity signal related to [inverse document frequency](https://nlp.stanford.edu/IR-book/html/htmledition/inverse-document-frequency-1.html).
Require at least two votes for the first and less than one for the
second, with at least two characters of matching terms in the first
title. Protect a second lead with its own rare term (up to three
postings), an exact heading or identifier, or a title hit of two or
more characters (one for a term matching eight pages or fewer).
Leave a removed slot empty. No new database queries.

The rule was tuned on earlier libraries. Freeze it before reading
Groves. Four new lives in Japanese, Portuguese, Chinese and English
follow the same schedule as Lake. Two authors supplied 160 page
versions and 192 questions. Two independent editors reviewed every
question at each wave, changing three pages and 59 questions without
changing labels. Run `pair-groves`. Allow changes in every language.
Keep the existing acceptance criteria and both combined probes.
Also refuse any question with fewer required hits, even when
the result was already incomplete, over all 960 ordinary and 1,140
combined reads. Treat these as correlated stress tests.

### Groves result

Reject [the proposed rule](voting.patch). On the final 192
questions, clean useful suggestions rose from 49 to 51. Questions
with an unwanted page fell from 126 to 124. Both changes fell short
of three. Both arms found 187 of 208 targets and issued 11,052
statements. Note bytes went from 99,271 to 99,100. Warm p95 went
from 1.41 to 2.50 ms. Over the 960 ordinary turns it gained 12
clean results and lost none.

The distinction emerged in the combined questions. With one explicit
name, it gained four clean pairs and preserved 535 hits across 300
questions. Without an explicit name, it lost two complete pairs,
falling from 1,129 to 1,127 hits in 840 questions. A rare match
may anchor one topic without making a weaker second topic redundant.

Reproduce with `git apply --unidiff-zero` in a disposable candidate.
The comparison used Node 24.24.0 and ICU 78.3, data digest
`466be3bb640d00b3ca8cde2162ee9f714d740089dace4d77a0d080e35fe16087`
and harness digest
`76f045241c3a479e07e4273235fad9a79a332f7fd23f713b958f87ceab71f1e0`.

A later review found that the final pavilion page explained the repair
but no longer stated the initial suspicion or where the bucket went.
An adjacent page mentioned the bucket. The question still asked about
the first response. We restored this sentence to the final account
in both arms and kept the labels and rule fixed.

> We first blamed the gutter and put a bucket under its worst joint.

The rerun preserved all counts in the comparison above, including both
lost pairs. Final p95 was 1.41 and 1.42 ms. This is a correction on
seen data. The current data digest is
`2d2abde86214129861ffab2b80c00bb5ca2c5c1c224bfb3ddaae9497637e3ece`,
with harness digest
`2f7958641e2d09e4fd9142d71d0573fbd93286e61a69254b10c93db7a05a2f75`.
To reproduce the initial comparison, omit the restored sentence and
its trailing space and restore the original data digest in `catalog.mts`
in both disposable checkouts.

## Preregistered decision

A challenger must pass every condition. Counts refer to the primary wave unless specified otherwise.

1. Keep every clean one-page success and introduce no new harmed question. Across all reads introduce zero new lists containing only wrong pages, extras on turns without a required target or one-sided ties.
2. Do not increase harm, extras, extras outside the directory or lists starting with a wrong page. Preserve or improve both precision measures.
3. Preserve or improve useful questions, required hits, recovered hidden targets, complete joins and complete joins where the incumbent found no explicit name.
4. Preserve or improve `alwaysClean` and `partialReady.useful`. Do not increase the number of repeated questions ever harmed, stable successes displaced or questions harmed during partial publication.
5. Gain at least three net points and either three useful questions or three fewer harms. Improve net for at least two owners and retain positive net improvement after omitting any one owner.
6. Allow at most 1,280 additional note bytes per newly useful question. Cap SQL at 1.30 times incumbent SQL plus two statements per primary question. Warm p95 must be at most 50 ms.

These are engineering thresholds chosen before the transfer comparison. Repeated questions, overlapping facts and only five independent lives preclude treating the entire turn count as independent evidence. This trial measures first-turn wiki routing over clean synthetic pages. It cannot establish real-world prevalence, answer accuracy, revocation correctness or model behaviour.

## Design sources

The emphasis on useful next steps follows [Hatchery's discussion of search cost and information scent](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory). The matched changes and controls draw on [contrast sets](https://aclanthology.org/2020.findings-emnlp.117/) and [CheckList](https://aclanthology.org/2020.acl-main.442/). The distinctions between rivals, complementary facts and changes over time draw on [SubtleMemory](https://arxiv.org/abs/2606.05761) and [RECON](https://arxiv.org/abs/2607.16716). All stories, labels and thresholds were authored for this trial.
