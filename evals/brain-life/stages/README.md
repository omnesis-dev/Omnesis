# What happened when plans changed

One edited clause in the last of three originals can settle a plan, cancel
it or leave it unresolved. A useful page lets someone tell which of these
happened and recover a separate practical detail from the earlier records.

## Design

Three authors created 36 fictional pairs in eight languages. They share
neither inputs nor answers with the earlier sets. Within a pair the page
title, earlier two originals and eventual question stay fixed. The last
record changes at a decision point. Two model readers working separately
on shuffled records without keys agreed with all 72 outcomes. They flagged
ambiguities in one question about print quality and one announcement of
cancellation. The final version asks about execution explicitly and makes
the cancellation direct. These judgments check the original labels. They
do not independently verify every part of the explanation.

Compare three independent first drafts of each page. The writer receives
only an existing title and originals, with a limit of four statements and
360 characters of statement text. The same six paragraphs on synthesis and
coverage from the Brain go to all arms. This tests writing under a tight
length limit. It supplies the grouping, simplifies the tool schema, requests
literal evidence, and omits the publication verifier and follow-up edits.

- **Ordinary** uses the shared instructions.
- **Contrast** asks whether every record could still be true if this
  particular result had never happened.
- **Register** adds a small table of actions, stage and evidence to that
  check. The page must stand on its own when the table is discarded.

Balance all six arm orders. Use fresh model sessions without tools, no
question or grading information and no second chances. Keep a statement for
reading only if it has a nonempty body and all its quotes are literal spans
of at least eight characters from the named originals. Count length problems
separately, including them in the stricter score. The table cannot rescue a
missing fact. Record delivered characters, completion, generation cost,
structural losses, unsupported facts and mistaken completion separately.

Before reading outputs, define a successful pair as both pages accurately
establishing the state of the target action and giving the earlier detail
the question asks about, with no unsupported material claim. Have two
independent readers evaluate anonymous pages and the cited originals. Use
a third judgment for disagreements. Require at least four additional
successful pairs out of 36, no increase in false completion or pages with
unsupported facts, and no loss of complete pages on the 60 earlier subjects
in the companion experiment before considering changes to the writer. Also
report correct pages within budget and check the cost of any improvement.
These are exploratory criteria. A promising result would need a fresh test
in the full publication path. A null result may reflect easy outcomes or
low power to detect small effects.

For companion subjects D–F from [earlier lookups](../pockets/README.md),
omit headings, use the two original bodies without a time ordering, and
score whether a reader could answer the held-out two-detail question from
the retained statements. This is a check on transfer to tasks where a
change in status may not be important. Charge unsupported assertions on
every page, even if the detail the question asks about survives.

## Binding the evidence before summarizing

The first drafts sometimes kept a correct central result while inventing
a minor cause, performer or completed background action. A direct quotation
can also be much too short to establish a claim that the full source
does support. Separate sentence selection from generation. Give every
sentence a stable number **within its record and this request only**.
The proposed writer names one or more such coordinates before writing
each statement. The gateway can supply the exact excerpt itself. A
coordinate proves presence. It says nothing about the meaning or scope of
a paraphrase.

Treat J–L and the earlier subjects as development material. Compare
three ways of assigning support to the same task.

1. Ordinary independent first drafts from the earlier study.
2. The very same claims, expanding each unique quote to its enclosing
   sentence(s) inside that record. Do not fill any gaps from other records.
   A repeated phrase does not identify an occurrence. Count unchanged
   statements and measure extra evidence bytes.
3. One new independent draft per page. The writer sees the same records
   with sentence boundaries, the ordinary instructions, a request to bind
   each detail to the right actor, stage and source, and a schema for
   selecting evidence by sentence. Reject an invalid reference without
   credit, including an otherwise accurate statement.

Use the same two independent readers per anonymous item and a deciding
vote for disagreements, including the earlier versions for calibration.
Neither quotations nor the original records may supply a missing part of
the answer. Count support from the quoted context, factuality from the
originals actually cited, preserved details, length and cost separately.

Before testing fresh topics, fix the method. In the independent replication
use newly generated ordinary and sentence-based drafts in alternating order.
Also expand ordinary excerpts without a second model call. The primary
unit is the pair. On both versions, require a correct outcome and retained
detail, no unsupported material assertions and sufficient quotations within
the statement budget. Require at least four extra successful pairs among
30, with no increase in unsupported pages or mistaken completions and no
loss of fully informative factual pairs before considering a product change.
Report comparisons against both ordinary versions. Count all assigned
positions, including omissions. Never use the creative writer to judge
its own work. These are quality experiments, outside CI.

The distinction between reference resolution and support follows
[Attributable by Construction](https://arxiv.org/abs/2606.23989).
[ProvenanceGuard](https://arxiv.org/abs/2606.18037) motivates checking
each statement against the right record. The comparison with cheaper local
repairs draws on [MemMend](https://arxiv.org/abs/2611.25721). These are
adaptations. We do not reproduce the papers' systems or their results.

## Results

In the first 36 pairs the ordinary, contrasting and register methods
produced 28, 32 and 31 complete, factual pages respectively out of
72 attempts. All three got both sides right on nine pairs. No pair
passed the quotation and length tests on both sides. The contrasting
instructions improved recognition of the final stage from 63 to 71
pages, leaving 30 pages with unsupported facts. The register reduced
the number of unsupported pages on the earlier 60 independent subjects
from 18 to 10 but left nine pages empty. We retained neither change.

For the new evidence comparison we regraded the earlier answers alongside
the new ones. A grade can change under independent reading. The main
comparison is on the fresh 30 pairs, across 120 completed requests to
GPT-6 Luna. Expanded uses the ordinary text without a new request. A
single invalid or omitted response still costs its place.

| Fresh pages, out of 60                       | Ordinary | Expanded | Select sentences first |
| -------------------------------------------- | -------: | -------: | ---------------------: |
| Correct state and detail with factual prose  |       33 |       33 |                     39 |
| Also supported by the excerpts               |        4 |        9 |                     34 |
| Also within budget, every statement retained |        2 |        5 |                     13 |
| Unsupported assertion                        |       15 |       15 |                     11 |
| Exceeded at least one limit                  |       16 |       16 |                     33 |
| Total excerpt bytes                          |   16,073 |   21,676 |                 36,137 |
| Both versions fully pass, out of 30 pairs    |        0 |        0 |                      1 |

The two primary readers differed on 13 of 179 distinct nonempty pages.
A third read those 13 independently. Majority votes are per criterion.
The new method improved evidence assignment at a cost in length and missed
the four-pair requirement. It remains an experiment.

## Reproduction

The writing benchmarks are separate from ordinary tests. Use a private
directory outside the checkout, the configured manual model and a live
executable quota guard. Only the middle command requests inference.

New plans bind the writer, scoring code, manual runner and the selected
collection's complete files, including questions and answers withheld
from the writer. These checks are stricter than in the reported experiments.
Use the same checkout for all three commands. An older plan or an edit
to any of those inputs requires a fresh directory and a new study.

```sh
f=evals/brain-life/stages/anchors.mts
bank=fresh
study=$(mktemp -d)
node --import tsx "$f" dry "$bank" "$study"
node --import tsx "$f" --manual-gpt-6-luna "$bank" "$study" "$guard"
node --import tsx "$f" report "$bank" "$study"
```

For the first comparison use `run.mts` and choose `changes` or
`subjects`. Each needs a separate directory. For these two banks
`anchors.mts` only runs the sentence-based writer. To compare with an
earlier ordinary draft, check identical scene inputs, then use
`expandPage` on that saved draft. In report mode `compare` and
`compareAnchors` return the individual pages as well as the CLI totals.

For independent grading, randomize unique outputs without the key,
method or expected answers. Show title, question, originals and
statements with their citations. Grade five binary criteria. Can the
reader tell the action's state from the page alone? Does it retain
the requested earlier detail? Do the cited originals support every
material assertion including attribution? Do the quoted excerpts
suffice? Did the page upgrade an unconfirmed outcome to an accomplished
fact? Only yes, yes, yes, yes, no can pass. Do not credit information
only in the evidence as part of the summary. Expansion can change
only the fourth answer. Apply the mechanical limits after these votes.
Treat an empty page as a miss without inventing an error.

## Keeping the detail when space is short

The previous trial lost many otherwise adequate pages at the final length
check. Test an allocation before writing instead of cutting a sentence
in half afterwards. Reserve one short independent assertion for the
state of the subject and at most two for the details that change a
decision. Reuse the same source and sentence numbering and the same
overall acceptance limits. Score a blank or missing page as a miss,
including an invalid required statement. Reject guessed positions.
The alternatives are discarded after writing. Do not give the writer
the question, the outcome labels, future documents, or any other draft.

The strict score already required every offered statement to survive.
The runner now also withholds a compact page from reading when the state
fails validation, even if an optional fact survives. It still counts the
attempt, the offered statements and their length. A bad optional fact
alone leaves the valid state available for reading.

Run one arm with the original sentence-first method, one with the new
allocation. For each, measure both the selected sentences and the cost
of citing the full short records the writer selected, like whole-source
references. Replacing an excerpt with its complete source can affect
only the excerpt grade. It cannot change which assertions were made,
what they omitted, which records support them or what a reader would
know from the text. Count the full byte cost separately. This is a
test of coverage in the writer. It does not run the publication gate.

Use M and N for development if needed. Test on newly written V and W,
15 pairs each. On the selected sentence comparison require at least four
more of 30 pairs meeting all earlier criteria on **both** versions.
No additional erroneous completions or pages with unsupported assertions.
No loss in the number of pairs with complete factual prose, and no growth
in total assertion bytes. The full-source comparison is secondary. Report
wording and evidence costs on every arm, and adjudicate independently.
Both prompt variants are simplified first drafts, using the gateway's
editorial principles on a given set of originals. Apply the same earlier
subject test before using a result to guide an editor.

This combines the preceding work on attribution with the idea of
separating storage cost and later task value in
[What to Keep](https://arxiv.org/abs/2607.08032). These thresholds
are design choices for a small local study.

## What the smaller drafts kept

Both methods ran on all 60 histories in V and W. All 120 requests
completed. Two independent readers reviewed 119 nonempty drafts in
different orders without knowing which method made them. A third reader
graded 12 disagreements. The table uses per-criterion majority votes.

| On V and W                                           | Choose sentences | Assign space first |
| ---------------------------------------------------- | ---------------: | -----------------: |
| Nonempty within budget, all statements retained / 60 |               31 |                 60 |
| Correct state / 60                                   |               56 |                 55 |
| Practical detail / 60                                |               47 |                 45 |
| Correct state, detail and factual prose / 60         |               34 |                 33 |
| Also supported by the selected excerpts / 60         |               29 |                 26 |
| Also within budget with every statement / 60         |               12 |                 26 |
| Both versions pass every requirement / 30            |                0 |                  9 |
| Both pass with whole supporting records / 30         |                1 |                 12 |
| Pages with an unsupported assertion / 60             |               16 |                 15 |
| False completions / 60                               |                0 |                  1 |
| Assertion bytes                                      |           18,296 |             12,061 |
| Selected evidence bytes                              |           28,093 |             28,787 |
| Entire cited records in place of excerpts, bytes     |           48,125 |             54,903 |

Assigning space first cut the prose by 34% but left both methods
at 12 pairs with complete factual prose before applying citation and
length limits. Only six of those successes were shared. The new writer
mistook a booking on a program for confirmation of a performance.
Both reviewers independently flagged it. The no-new-false-completion
requirement failed. We did not replace the editor. A shorter page
gave no evidence of reduced generation cost either. The fixed-slot
writer used 717,068 input tokens including cache hits and 12,821 output
tokens against 704,588 and 11,607. For an independent check on general
summaries, compare against the earlier 60 subjects as below.

On the earlier 60 subjects the two readers graded all 120 drafts again
in a mixed order. They differed on 15 drafts, 13 of them on sufficiency
of the quoted passages. The same third-reader rule applied.

| General subjects, out of 60                  | Choose sentences | Assign space first |
| -------------------------------------------- | ---------------: | -----------------: |
| Both answers present and prose factual       |               34 |                 24 |
| Also supported by the excerpts               |               31 |                 18 |
| Also within budget, every statement retained |               19 |                 17 |
| Unsupported assertion                        |               15 |                 20 |
| False completion                             |                6 |                  5 |
| Exceeded at least one limit                  |               17 |                  1 |

Space allocation helped with length on both tasks. On the general
subjects it lost 20 complete factual pages and gained ten before applying
the size and excerpt limits. That transfer result independently rules
out using the shorter instructions across the library.

To repeat the comparison run the three commands above with
`f=evals/brain-life/stages/compact.mts` and `bank=chapters`. This
produces both writers on V and W. In another new directory choose
`bank=subjects` for the shorter writer, and compare with
`anchors.mts` on the same subjects in a separate directory.
For those subjects the first two grades are the first and second parts
of the question, in order. A complete page requires both. No time
ordering is implied by the two records. For either comparison call
`run` in report mode for compact drafts and `fullSupport` for
their full-record comparison. All quality judgments require separate
reading. Do not assume that validation of sentence numbers supplies
any of these semantic grades.
