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
