# What does the life overview tell a reader?

[The Bitter Lesson for Agent Memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory)
distinguishes avoiding a lookup from making the next lookup easier.
A page that is easy to find may still lack the answer.
[Conversational retrieval and answerability](https://arxiv.org/abs/2609.03482)
motivates measuring those stages separately.

## Setup

Run `node --import tsx evals/brain-life/sections/focus.mts` with no
experimental patches. Each of the three familiar books has ten
subjects with six requests apiece. The 150 answerable requests include
30 that never name the subject. Another 30 name the right subject but
ask for absent information. Each request gets six presentations. Start
with and without Markdown links in the saved overview, then allow
8,000, 2,000 and 900 characters. These are repeated measurements,
not 1,080 independent questions. The books use scripted verification.

In a real owner view, related pages attached to the overview can be
followed by a separate directory. Count a target attached to the overview
and one listed first among those attached. A zero rank means no attached
link. Also check visibility anywhere in the two sections. The scripted
reader [scores visible titles](../pockets/trace.mts), distinctive words
and matching observations. It gets a second try from scratch with the
same extra page suggestions that a normal chat can receive. The scorer
only checks the intended page after both choices. No model runs.

An early diagnostic parsed only partial overviews. It ignored links and
prose in whole views. The corrected reader also sees separate paragraphs
of a whole overview, without borrowing words from a different paragraph.
Both arms below use that reader.

## Paired results

The earlier arm used the gateway at `bc786539d`. The second checks
observations matching the question first even on shorter pages, then
gives their supporting pages priority. Both retain whole prose when
possible. Here are the results with Markdown links. Each row covers the
same 150 answerable requests.

| Limit | Target attached before | After | First before | After | Total bytes before |   After |
| ----: | ---------------------: | ----: | -----------: | ----: | -----------------: | ------: |
| 8,000 |                    120 |   123 |           15 |    41 |            377,600 | 377,600 |
| 2,000 |                     65 |    84 |           15 |    41 |            369,900 | 369,900 |
|   900 |                     10 |    21 |           10 |    21 |            234,300 | 234,497 |

No previously attached target disappeared. Without Markdown, the whole
overview fit at both larger sizes. Both repeated the first row's counts
at 322,700 bytes. The smallest size reproduced the last row.

The directory made every target visible in each arm. The reader's
choice was unchanged across revisions and budgets. It picked the target
for all 120 answerable named requests and for 3 of 30 indirect ones
with the overview and directory alone. The separate page suggestions
raised that to 22 of 30. Three indirect requests led to a different page
and five to none. Those notes added 109,383 bytes across the 150 requests.
The reader also found the page in every absent-detail case, which says
nothing about its ability to decline. This shows better placement of
links under pressure. It establishes no improvement in answer accuracy.

## A shorter note with the same titles

The owner already receives the full evidence policy in the retrieval
instructions and tool description. Give it a shorter reminder with the
named pages and the possible matches. Keep both lists separate. Retain
the warning about titles, the historical lookup, the check for conflicting
information and the requirement to read originals unless the exact
returned statements are authorized. Leave other readers unchanged.

Compare the command above at `fb0cd8272` and with the shorter reminder.
All 1,080 presentations produced the same scripted choices. At 2,000
characters with links in the overview the note appeared on 145 of 150
answerable requests. These notes fell from 109,383 to 66,443 bytes.
The combined view and notes fell from 479,283 to 436,343 bytes. The
script picked the target 142 times, another page three times, and no
page five times in both runs. On the 30 missing details the notes went
from 22,584 to 13,534 bytes. The script found all 30 pages each time.

[TurnCost](https://arxiv.org/abs/2610.15093) motivates separating
per-turn inputs from total model work. This measures just the text
above. It excludes tools, history, generation and caching. A script
reading the same references cannot show whether a model follows shorter
instructions as well.

## Following a statement the overview already identifies

The [reader test](../../../packages/gateway/src/agent/knowledge-document-port.test.ts)
creates a timetable of 40 departures on four lines. Twelve trip descriptions
on the overview cite particular departures. Several refer to the same line
by nickname or in another language. Six targets fall beyond the first 32
pointers. This deliberately tests the cost of losing an existing link.
The script starts with the intended overview statement in every case.

```sh
npm run test:unit:vitest -- packages/gateway/src/agent/knowledge-document-port.test.ts -t 'exact cross-page'
```

Each request gets one read of the timetable using the same document ID.
Count a hit only if the serialized response pairs the intended claim with
the right original. The comparison counts the UTF-8 bytes of all twelve
timetable responses, excluding the overview, requests, tool definitions
and later source reads. The first two routes were measured before adding
the third and gave identical results on replay.

| Reader                     | Correct pointer present | Response bytes |
| -------------------------- | ----------------------: | -------------: |
| Ordinary page              |                  6 / 12 |        243,204 |
| Page with the question     |                  4 / 12 |        104,834 |
| Page with the linked claim |                 12 / 12 |         53,187 |

The script followed all twelve exact pointers with a second tool call
to read the corresponding departure from the original. A page read by
itself gave no permission to cite an original. Separate cases check
conditions, conflicting records, changed evidence and missing links.
The study uses one synthetic page. It measures what reaches the reader,
not whether a model can choose the right trip or give a correct answer.
A missing link still needs another search.

An experimental pass started only with each of those twelve questions. It
marked the synthetic observations as checked, then used a modified overview
reader, the same page backing and the same tool for the next read. Before
the change zero of twelve openings supplied an exact link. After it, all
twelve led to the right claim and original pointer in this test only. The four underspecified
or tied controls received no exact link. The check for the best match uses
the existing question score, before sampling pages. If a claim needs two
premises, the optional hint is absent. It is also omitted if it would
displace a page link or observation. This is a route to inspect, never a
finding that the original is sufficient.

These examples extend the [information scent argument](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory)
to links between claims. [MemWeaver](https://arxiv.org/abs/2601.18204)
discusses keeping original passages accessible alongside relationships.
[The RRR evaluation](https://arxiv.org/abs/2611.15644) motivates measuring
what actually reaches the reader inside the response limit.

### When to offer an exact destination

A matching page and a useful pointer are different tests. The question
may need a different section, two records, or something the page cannot
answer. See [Beyond Relevance](https://arxiv.org/abs/2604.08920) and
[Relevance Is Not Sufficient Evidence](https://arxiv.org/abs/2609.37469).
Score after serialization, matching the actual page and claim to the
original behind them. Count any necessary pointer separately from the
ones that cover the complete set. This study never opens the original
or gives the reader permission to cite it.

A broad draft offered a link for the unique top match with one support.
The narrower rule also requires a third of the observation's routing
terms or a shared unique ticket. If the question names two different
tickets or names a different one, the broader search remains available.
Use the same normal page order and size limits.

Use Ink, Dune and Pool for development and freeze the narrower rule.
Then compare both on Cirrus and Elm with `--independent`. These books
have been used in other experiments. Use the linked 8,000-character
case for decisions, with the remaining five presentations as budget
checks. Retain automatic selection only with at least 75% necessary
among links offered on the later books, no links to a different page
and at most one link on an unanswerable question. Require a positive
yield on the later books and keep the twelve crowded timetable hits.
A negative result still permits a reader to pass a known claim identifier.

| Cohort    | Rule   | Complete | Partial | Other claim | Other page | Missing | No link |
| --------- | ------ | -------: | ------: | ----------: | ---------: | ------: | ------: |
| First 180 | Broad  |       17 |       6 |           9 |          7 |       4 |     137 |
| First 180 | Narrow |        5 |       2 |           0 |          0 |       1 |     172 |
| Later 120 | Broad  |        9 |      12 |          30 |          2 |      12 |      55 |
| Later 120 | Narrow |        6 |       4 |           1 |          0 |       2 |     107 |

The narrower rule passed the necessary-link rate (10/13) on later
books but exceeded the missing-information limit. Reject both versions.

### A second question about the same subject

On a page with six claims, knowing the topic can be insufficient to
pick the right one. Try a stricter reader. Look for a distinguishing
word outside the page title that is present in only one of the overview
observations. The rule can also recognize a single shared distinctive
identifier. Keep the same source, reading and prompt limits.

Freeze this rule before reading any questions in the new Seasons bank.
In each of five separate snapshots, four pages have six different
originals each. Three observations on the overview point to three
different claims per page. A second author working from the originals
alone wrote six single-record questions per topic, one join and one
plausible gap. The answers and excerpts are held out of the publisher.
Compare against the narrower previous rule. Score all 160 questions,
including 20 where an exact link would be misleading. Use the ordinary
linked opening at 8,000 characters as the primary decision, plus five
layout and length checks. Require at least 85% of offered links to reach
one necessary source, no wrong page or missing-information links and
at least one useful link. Keep all twelve timetable cases and the
75% threshold, no wrong page and at most one missing-information link
on the previous two books if the new rule still suggests links there.
Otherwise leave automatic links off. Treat partial support for a join
as partial in every table.

| Reader              | Complete | Partial | Other claim | Other page | Missing | No link |
| ------------------- | -------: | ------: | ----------: | ---------: | ------: | ------: |
| Narrow              |       33 |       3 |          25 |          1 |       4 |      94 |
| Distinguishing clue |       30 |       3 |          10 |          0 |       1 |     116 |

The third design recovered 33 useful leads among 44 offers. One
apparently exact destination was suggested for an unanswerable detail.
All twelve timetable cases survived but this broader test failed both
the 85% and missing-information limits. One question asked for a
supper time. The overview link concerned a venue change. They shared
the name of the event. Identifying it did not supply the time.
Keep the page-level suggestion. An owner reader can still follow an
explicit premise supplied by provenance or a recheck.

Reproduce the diagnostic variants only in a disposable checkout. Apply
the patches in order and stop at the desired rule. No changes to scoring
or to the ordinary reader are required. The timetable test in the
shipping tree explicitly guards against narrowing on the opening alone.
Run the normal test suite on an unpatched tree.

```sh
p=evals/brain-life/sections
git apply --unidiff-zero "$p/link-broad.patch"
git apply --unidiff-zero "$p/link-narrow.patch"
git apply --unidiff-zero "$p/link-contrast.patch"
node --import tsx "$p/focus.mts"
node --import tsx "$p/focus.mts" --independent
node --import tsx "$p/seasons.mts"
```

The denominators above use `linked === true` and `rootMaxChars === 8000`.
The source judgments certify an exact excerpt in each original.
The scripted verifier and scorer cannot establish that every paraphrase
is justified or that an agent will choose a useful page.
