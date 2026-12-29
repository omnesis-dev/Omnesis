<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Can an earlier follow-up save the next lookup?

An owner asks where to collect painted drapes. The first six originals
include the consignment note, but several invoices and rehearsal notes rank
ahead of the collection instructions. The consignment note gives a label.
A second search for that label finds the instructions. If a new unrelated
record arrives and the owner asks again, does the first search now open both?

Run the optional benchmark from the repository root with the usual workspace
dependencies. It uses isolated in-memory databases, with no model, gateway
process or network connection.

```sh
NODE_ENV=test node --import tsx evals/brain-life/companions/trial.mts
NODE_ENV=test node --import tsx evals/brain-life/companions/trial.mts --sweep
```

## What each run measures

The 25 fictional histories contain 203 initial originals in seven languages.
Each has two required originals among records on similar subjects, a phrase
present in both, a separate arrival and a correction. Witness positions
vary. Each record belongs to one of four sources with the default stream.
A virtual clock places each arrival and confirmed read on the same timeline.
The gateway sees titles, bodies, times and ordinary source identities.
The expected record positions, interventions and grades stay in the runner.

One script calls `knowledge_recall` with the question and a limit of six.
In a normal run it can ask for the phrase with a limit of four only after
reading the record containing the clue and missing the second original. The first
turn tries to quote both complete originals using the ordinary citation tool.
The script has the intended phrase and witnesses. It tests the reader given
that path, with no attempt to measure whether a model could discover the
path, recognize a correction or answer correctly.

After the intervention, the same script and search database run three times.
`off` has no history, `unrelated` has the prior episode's history in a circular
rotation, and `matched` has this episode's history. The rotation tests
unrelated questions. Separate controls probe mistaken and conflicting
answers to the same question. The script makes an
explicit search in every arm. Automatic opening, prompt style, model retries
and total conversation costs are outside this comparison.

Both the in-memory lexical index and SQLite FTS5 use the gateway search
pipeline, document port, relationship lookup, batch publication checks and
the providers' pending read confirmations. Both engines reuse the same
histories. Count them separately.

- `first` counts histories with complete reads of both witnesses in the first
  batch. `both` also credits a scripted follow-up. Repeated copies of one
  original cannot supply the other.
- `earned` counts earlier turns that accepted both quotes and ended normally.
  Even an intentionally wrong answer in a control can earn two quotes.
  Learning also requires a confirmed follow-up read and a clue absent from
  the owner's question. The first original has to match that question.
  A title or verified quotation on each side must contain the clue.
- `repeated` counts intermediate answers that read and cited the pair in
  a single batch, before measuring the third question.
- `calls`, `searches` and `reads` count recall invocations, underlying search
  requests and document slots. `characters` counts serialized result text
  in UTF-16 units. It estimates the cost of the returned text and excludes
  tool arguments and model output. `firstReads` and
  `firstCharacters` cover just the opening batch.
- `changed` counts any movement among the first complete reads compared with
  the fresh ranking. `newlySelected` counts additions of the old second
  witness. `rotatedChanges` checks the unrelated history. `removed` counts
  first batches that exposed the withdrawn witness.

## Example results

Each row uses 25 questions. The independent condition adds a short bird
watching note in a new source. The sweep repeats it with four histories per
library and again with guided follow-ups that pass the first reads through
`alreadyRead`. In the ambient condition the story id determines which existing
source receives an everyday note, independently of the answers. This picks
a witness's source in 11 of 25 histories. The artificial `separate` control
uses the same notes but chooses a source holding neither witness.

Two more conditions measure the third question, four hours after learning.
An intermediate question at hour two tries to read and cite both originals
in one batch. In `repeat` the first new note comes after that question.
In `repeat-arrival` two notes arrive in separate batches of one independent
source, one before each repeat. The second answer can advance the list
of checked arrivals only when the provider confirmed the pair, the answer
cited the same two revisions and all checks still pass. The first answer's
six-hour deadline stands.

| Arrival and library         | Index  | Both originals in first batch, off | Rotated | Matched | Recall calls, off → matched |
| --------------------------- | ------ | ---------------------------------: | ------: | ------: | --------------------------: |
| Independent                 | Memory |                                  6 |       6 |      21 |                     43 → 28 |
| Independent                 | FTS5   |                                  6 |       6 |      22 |                     43 → 27 |
| Independent, four histories | Memory |                                  8 |       8 |      23 |                     40 → 25 |
| Independent, four histories | FTS5   |                                  8 |       8 |      23 |                     40 → 25 |
| Guided                      | Memory |                                  6 |       6 |      21 |                     43 → 28 |
| Guided                      | FTS5   |                                  6 |       6 |      22 |                     43 → 27 |
| Ambient                     | Memory |                                  6 |       6 |      11 |                     43 → 38 |
| Ambient                     | FTS5   |                                  6 |       6 |      11 |                     43 → 38 |
| Separate (artificial)       | Memory |                                  6 |       6 |      15 |                     43 → 34 |
| Separate (artificial)       | FTS5   |                                  6 |       6 |      16 |                     43 → 33 |
| Third question, one note    | Memory |                                  6 |       6 |      21 |                     43 → 28 |
| Third question, one note    | FTS5   |                                  6 |       6 |      22 |                     43 → 27 |
| Third question, two notes   | Memory |                                  4 |       4 |   14–15 |                  44 → 33–34 |
| Third question, two notes   | FTS5   |                                  6 |       6 |      21 |                     43 → 28 |

The independent memory-index run used 140 first-batch reads in each arm.
First-batch text grew about 0.2%. Including follow-ups, reads fell from
177 to 146 and text fell about 21%. Guided follow-ups already saved 19
reads without memory. With memory, guided reads dropped from 158 to 143
and text fell about 14%. Coverage after two calls held steady in every
comparison. It was 23 of 25 for mixed libraries and the memory index with
two new notes, and 24 of 25 otherwise. A first search that misses the clue
entirely can still fail. Changed wording, busy sources or coarse timestamp
ties can suppress learning or reuse.

The intermediate question earned both quotes in 24 histories with no new
material and in 20 or 21 after a new note. In six fresh inventories the
memory index with two arrivals produced the range above. In one history
the gateway-assigned document ids broke a tie between the top two records.
When the third search returned those records in the other order, the
shortcut abstained.

The sweep includes nineteen controls. They change caller, question, age or
cancellation status, introduce competing or mistaken citations, discard
a provider delivery, add a new record to an existing witness's source
(in the same stream or a different one), modify or withdraw an original,
add a burst of records or introduce a possible correction. Corrections
name the topic, name the clue, give no specifics or use a `succeeds` link
without repeating the topic. Two link controls change the relationship
between old records without changing either text. Another control checks
expiry exactly six hours after the first answer even though the agent
cited both records again after two hours. No control changed the first
selection on either engine in this run.

Each engine accepted two quotations in 23 deliberately mistaken answers.
In 17 further histories a provider discarded the follow-up and an explicit
fetch supplied the second original. The competition condition produced
24 additional answers with a different pair in the same library (`rivals`).
These controls test the extra effect of history. Ordinary retrieval can
still return an outdated original. A mistaken pair could share an incidental
phrase and a new correction might use unfamiliar wording. Even an unrelated
link or a busy source can block a useful shortcut. In particular, a short
name can lose every word in ordinary search tokenization. An extra check
compares fragments common to the two originals against newly arrived text.
It only blocks reuse. It stores no fragments. A separate check compares the
links to and from each original. It skips the agent's own citation links
and declines the shortcut if either neighborhood is too large to check.

## Why measure this

[Learning to Retrieve from Agent Trajectories](https://arxiv.org/abs/2604.04949)
uses evidence from multi-step search to train retrieval. This benchmark uses
successful later reads as a small local signal.
[The Retriever Should Remember](https://arxiv.org/abs/2608.22767) studies
reusing past relevance judgments to reduce repeated ranking work.
[Query-conditioned reuse](https://arxiv.org/abs/2608.12847) motivates
holding the current task and budget fixed while changing the prior help.
The mechanisms here are deterministic and do not reproduce the papers'
models or claim their performance.
