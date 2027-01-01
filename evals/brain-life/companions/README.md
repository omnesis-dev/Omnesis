<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Can an earlier follow-up save the next lookup?

An owner asks where to collect painted drapes. The first six originals
include the consignment note, but several invoices and rehearsal notes rank
ahead of the collection instructions. The consignment note gives a label.
A second search for that label finds the instructions. If a new unrelated
record arrives and the owner asks again, does the first search now open both?

To test the experimental ranking, apply the patch described below first.
Run the optional benchmark from the repository root with the usual workspace
dependencies. It uses isolated in-memory databases, with no model, gateway
process or network connection.

```sh
NODE_ENV=test node --import tsx evals/brain-life/companions/trial.mts
NODE_ENV=test node --import tsx evals/brain-life/companions/trial.mts --sweep
```

## Result when the agent chose the searches

The saved follow-up is **benchmark-only**. To reproduce its scripted
measurements in an isolated checkout, first run
`git apply evals/brain-life/companions/follow-up.patch`. Without the
patch the explicit search comparison is a negative control. Earlier
citations can still bring original records into the opening context if
their source inventory is unchanged.

The patch tests a specific idea. When a first lookup misses a document
that an agent later finds by a shared clue, remember a digest of that
lookup together with the two verified citations. If an identical fresh
lookup finds the same records, try exchanging one lower-ranked result for
the missing original. Skip this on a possible correction or competing
answer. The measurements in this section used that experimental code.

The four groups below each contain the same 25 fictional histories. All
100 chats finished. We specified at least five saved lookups, four more
complete first reads after the separate note, and no loss on grounding or
corrections. The agent **never** used the required first search shape,
even though 76 first questions matched the owner's exact wording. Its
ordinary instructions encourage extra phrases and leads. Only four of
50 paired first retrievals had identical tool arguments.

| Arrival       | Prior chat | First batch has both | Lookups | Quoted answer span | Quoted both records | Strictly grounded |
| ------------- | ---------- | -------------------: | ------: | -----------------: | ------------------: | ----------------: |
| Separate note | No         |                   16 |      26 |                 19 |                  10 |                 9 |
| Separate note | Yes        |                   15 |      26 |                 17 |                   9 |                 8 |
| Correction    | No         |                   20 |      27 |                 19 |                   3 |                 1 |
| Correction    | Yes        |                   18 |      26 |                 18 |                   2 |                 1 |

We found no demonstrated chat benefit from the exchange. These totals
do not measure activation on later searches. Nineteen replies made no
tool calls. For the 39 correction chats that did search, 38 received both
passages immediately. Fourteen answers contained both old and new values,
none only the old one under the literal rubric. A useful explanation of a
change can fail strict grounding, as can a self-contained correction
quoted on its own. Separate answer review is needed to tell the difference.

The measured chats used 206 model responses, 5,026,765 input tokens
(including 2,633,856 cached) and 23,533 output tokens. These development
examples informed the design. They are unsuitable as a held-out estimate.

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

## Optional owner chat comparison

Can this also save a lookup when the agent decides how to ask? The manual
chat comparison uses the same 25 development stories in four conditions.
One pair gets an unrelated note from a new source. The other gets a correction
from that source, with the previous answer still searchable. Each pair
compares a fresh question with the identical question after an earlier
successful chat. Their order alternates across stories. Each cell boots a
separate experimental gateway with the Brain enabled, background processing
parked and no generated pages. Physical IDs can vary. Ties in search order
can change even when the input text is identical.

The earlier chat is scripted. It asks `knowledge_recall` the exact question,
then recalls the shared label if the first batch contains just the first
witness. The script can use an explicit fetch to complete a missing read.
It separately searches the original corpus before citing. The gateway must
deliver both bodies and accept both exact quotes. Only a scripted run can
use a sixth response for the longest path. The paid limit stays at five.
`prior.second` counts the two-recall cases, `prior.complete` cases needing
one recall and `prior.fallback` cases needing an explicit fetch.
A successful rehearsal alone does not prove the shortcut applied.

The measured chat starts in a new owner session after the delivery. It has
no access to the earlier transcript. The agent sees its ordinary question
and the benchmark's read and citation tools. It can choose its search,
cite, answer directly, or ask for clarification. It has five responses,
including the answer. Only the optional `live` command sends the fictional
chat to `gpt-6-luna` through the managed Codex CLI.

Run from the repository root. Use a new directory under a private parent.
Set `GUARD` to an absolute executable path. It takes no arguments and must
exit zero to permit the next model call.

```sh
runner=evals/brain-life/companions/chat.mts
parent=$(mktemp -d)
study="$parent/study"
node --import tsx "$runner" dry "$study"
node --import tsx "$runner" live "$study" "$GUARD" 4
node --import tsx "$runner" report "$study"
```

`dry` uses only scripts. It checks all four conditions for the quarry story,
a diagnostic case where the prescribed follow-up can save a lookup.
Pass a final story count from 1 to 25 to extend the rehearsal. Each story
costs four gateway starts. The paid order always includes every story. The
last live argument limits new chats in this invocation, default one. The
full comparison costs at most 100 measured chats and 500 model calls.
The adapter checks the guard before every call. Resuming skips every
reserved chat, including failures and interruptions. Keep the scratch
directory intact and outside version control. The run checks the roster,
source, runtime and guard across batches. Only aggregate results belong
in a published report.

### Reading the result

- `first` records the first action, `firstSearch` the first retrieval.
  `noSearch` includes a citation-only turn and `noTools` a direct answer.
  `sameFirstAction` checks the tool and arguments across completed pairs.
  Direct answers count as the same action irrespective of their wording.
  `sameFirstLookup` compares only pairs with matching first retrieval calls.
- `exact` counts the first retrieval calls where the recall question matches
  the owner's text after trimming. `direct` also requires one distinct query,
  no survey, no leads and no skipped records. `usual` also requires six
  places. `warmRecoveryAndMatchingRequest` combines `prior.second` and
  `direct`. This is an upper bound on first-lookup opportunities. The order
  of the initial matches, citations, sources and links still have to qualify.
- `firstCovered` requires both passages on the first retrieval. `pairRead`
  allows later reads. `quoted` requires accepted quotes on the two actual
  original IDs. `anchored` and `sourceQuoted` check the connecting phrase
  and answer span respectively. `cleanPair` also requires every requested
  citation to have succeeded with the appropriate span. Corrections use
  the initial clue and the new record as the pair. `previousFirst` and
  `previousQuoted` count exposure to and citation of the old value.
- `target` checks a literal value in the answer after case and whitespace
  normalization. `value` excludes replies containing the alternative value.
  `otherOnly` and `mixed` separate an obsolete value from mentions of both
  on correction trials. `grounded` requires `value` and the clean pair.
  `oneLookup` also requires exactly one retrieval. This deliberately
  narrow rubric can miss a paraphrase, a helpful comparison or a sufficient
  correction cited alone. A negated value can match. Some spans test one
  detail, such as cabinet width or the posted teardown time. Inspect the
  retrieval and citation scores alongside the literal checks.
- `tools` includes annotation calls. `lookups` counts retrieval calls,
  including failed attempts, with a batch counting once. `reads` counts
  delivered bodies. Token `input` includes `cached`. A hard interruption
  can lose usage, so recorded cost is a lower bound. Compare assigned,
  started, finished, failed and interrupted counts before drawing conclusions.
  Paired gains, losses and saved lookups include only completed pairs.
