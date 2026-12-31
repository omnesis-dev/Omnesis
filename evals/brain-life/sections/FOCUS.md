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
