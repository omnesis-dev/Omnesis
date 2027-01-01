# Finding evidence inside a subject

A title match does not say which parts of a long article answer a
question. Here each of ten pages has 3–14 claims under several headings.
Authors wrote fictional personal records and short statements first.
Another author, shown only titles, headings of originals and original
bodies, wrote questions and answer keys. Earlier experiments supplied
two claims per page without sections. Keep that difference visible.

Each topic has two named single-record questions, two named questions
that require two originals, a plausible missing detail naming the page
and one question that identifies the topic indirectly. Each answerable
question has exact excerpts from the needed originals. The questions,
answers and expected excerpts are absent from the page publisher and
reader. Statement verification is scripted. The question is given to the
ordinary first-turn reader, and to a separate direct search in the same
fictional library. Compare the actual bodies that reach the model and
check citation permission for every expected record delivered.

The design borrows the distinction between utility and relevance from
[Beyond Relevance](https://arxiv.org/abs/2604.08920) and the idea of
close but insufficient evidence from
[Relevance Is Not Sufficient Evidence](https://arxiv.org/abs/2609.37469).
The proposed selector is inspired by
[MemPursuit](https://arxiv.org/abs/2610.15642) and
[work on selecting evidence sets](https://arxiv.org/abs/2607.12334).
It uses the indexed observations that the gateway already maintains.
We do not reproduce those authors' algorithms or assume their results
transfer to personal archives.

## Evaluation

Use the first book for development. Freeze the selection method before
evaluating the other two. The baseline with a two-claim limit cannot
automatically open these older records. Compare with the six-result
direct search and the cost of following references. To justify carrying
a new reader further, look for at least 20 full evidence sets among
100 answerable questions across the two later books, at least 80%
fully supported openings, at most four openings on 20 missing details
and no record from an unrelated page. Report all costs and each book
separately. Distinguish opening a necessary but insufficient original
from opening an unnecessary one, and evaluate citation quality separately
from body availability. Thresholds govern exploration, never test success.

## What reached the reader

With the proposed automatic reader, 13 out of 50 answerable questions in
Ink, the development book, received all required originals. Here is the
same frozen rule in the two later books. Each also had ten unanswered
questions.

| Book | Complete at opening | Partial | Opened despite missing detail | Direct search complete | Follow the page complete |
| ---- | ------------------: | ------: | ----------------------------: | ---------------------: | -----------------------: |
| Dune |                   6 |       1 |                             4 |                     48 |                       44 |
| Pool |                  12 |       0 |                             3 |                     49 |                       42 |

The automatic reader sent 31 records totalling 20,131 bytes. It met
the full requirement on 18 of its 26 openings. Seven unnecessary
openings and one partial one left it below both precision and recall
criteria. A busy week reduced its complete sets to 11. Search and
following the page both required an explicit lookup. These are
document availability results. They do not measure answer correctness.

The experiment stays out of normal builds. In a disposable checkout
compare the gateway, the optional two-record reader and its extension
to longer pages. Run these commands in order. No inference is required.

```sh
p=evals/brain-life
node --import tsx "$p/sections/run.mts" all
git apply "$p/pockets/automatic.patch"
node --import tsx "$p/sections/run.mts" all
git apply "$p/sections/passages.patch"
node --import tsx "$p/sections/run.mts" all
git apply -R "$p/sections/passages.patch"
git apply -R "$p/pockets/automatic.patch"
```

## How much could a better selector recover?

We measured what the proposed reader could see immediately before choosing
a document set. If the right page never reached the selector, changing
the ranking alone cannot rescue that question. The distinction follows
[tests of missing evidence before generation](https://arxiv.org/abs/2609.37469)
and [comparisons under a common retrieval budget](https://arxiv.org/abs/2606.29959).
The figures here come from our synthetic replay.

The **oracle** counts a question only when all required documents and
literal excerpts occur in the qualified candidates and fit in a single
packet of one or two originals. It uses the answer key only after the
turn. This is a ceiling for this particular selection step. It says
nothing about later delivery, permission to quote, answer quality or
whether another approach could find sufficient evidence elsewhere.

| Book | Answers possible | Oracle | Actual complete | Missing questions eligible | Busy oracle | Busy actual complete |
| ---- | ---------------: | -----: | --------------: | -------------------------: | ----------: | -------------------: |
| Ink  |               50 |     30 |              13 |                    6 of 10 |          23 |                   12 |
| Dune |               50 |     29 |               6 |                    8 of 10 |          14 |                    3 |
| Pool |               50 |     28 |              12 |                    6 of 10 |          17 |                    8 |

In Dune and Pool the best possible choice on the ordinary view could
supply 39 more complete sets. It would still leave 43 questions without
their proof. Fourteen of the twenty questions that ask for a missing
detail reach the selector with plausible documents. A useful selector
must be able to choose none. These libraries have been inspected and
are development data for any new comparison.

Run from a disposable checkout with all three patches initially absent.
The additional patch exposes a callback only for the in-memory replay.
No agent model or gateway process runs. Each export requires a fresh
directory outside the checkout.

```sh
p=evals/brain-life
study=$(mktemp -d)
git apply "$p/pockets/automatic.patch"
git apply "$p/sections/passages.patch"
git apply "$p/sections/reach.patch"
node --import tsx "$p/sections/reach.mts" all "$study/books"
node --import tsx "$p/sections/reach.mts" pockets "$study/pairs"
git apply -R "$p/sections/reach.patch"
git apply -R "$p/sections/passages.patch"
git apply -R "$p/pockets/automatic.patch"
```

The `all` export has 540 presentations. A single book name works too.
The optional `pockets` export has 1,620 presentations using the supplied
pages in libraries D–I. Those openings use both reader patches. The
previous two-record study used only the first. In this export a pocket
question requiring four originals cannot earn oracle credit, and a
required document uses its whole body as the quote.

- Give a selector **only** `candidates.jsonl`. Each row holds a question,
  the first blocking gate or `eligible`, and, when eligible, the visible
  page title, section, claim and associated original. Each qualified body
  must exactly match the stored text. Keep document and claim IDs for
  joins only. For a nonempty group of _n_ distinct originals add _n_ + 1
  to the sum of their `units` for JSON delimiters. Compare that with
  `budgetUnits` (1,500 UTF-16 units). Add the same delimiters and
  `headerBytes` to the sum of `bytes` for estimated UTF-8 cost. An empty
  choice costs zero. The exporter checks the estimate on actual eligible
  deliveries.
- Keep `assignment.jsonl` separate. It holds the book and presentation,
  the originals actually delivered by the baseline and their prompt cost.
  The ordinary, shorter and busy views repeat the same questions.
  Group splits by entire life. Never train on another view of a test case.
- Use `gold.jsonl` only for scoring by row ID. It holds the subject when
  known, request kind, necessary originals and their exact excerpts in
  matching order. A missing detail has no required original. Every
  question remains in the export, including one blocked before ranking.

## Separate independent books

Cirrus and Elm use the same sizes and constraints as the first three
libraries. Each has 61 originals, ten topics and 60 requests, including
ten asking for a missing detail. A separate author made each library.
The question writer saw only titles, headings and original
bodies. They could not choose examples from the wiki’s summaries or
the algorithm’s retrieved results. An independent model review checked
each question against the source material before revisions and scoring.
These are fictional, model-authored requests and model reviews.

The original `all` command keeps its three libraries. Use `independent`
in place of `all` for the two separate books, or name one directly.
Avoid using their scores for development before committing to a method.
The checks on the story structure and quotation keys run independently
of these quality measurements.

## Why the reader never sees some subjects

On Dune and Pool, join the three exported files by presentation ID.
Keep ordinary requests requiring at least one original, then group
them by the first recorded rejection. Of the 43 misses before selection,
22 lacked an exact match in the visible directory. Fourteen of these
were indirect questions. The combined length, comparison, time, number
and qualification checks deferred 20 requests, six of them indirect.
One further prompt did not trigger a page cue. The same order of checks
can hide other reasons to defer. In the busy view 52 of 100 answerable
questions stopped at a competing highlight before the directory check.
A deferral here leaves ordinary search available. It does not establish
that a check is wrong or that skipping it would give a good answer.

A separate study of [predicted questions](ANTICIPATE.md) tests the
other side of the problem. When there is a match, is there enough
evidence to justify interrupting the ordinary search?

## Replay after the routing change

[Matching complete titles](FOCUS.md) changes which pages are available.
The earlier results here and in [Selection](SELECTION.md) and
[Anticipate](ANTICIPATE.md) use the earlier page index. To check their
sensitivity, regenerate both exports as above on this revision, then
run the same fitted and vector comparisons. The writer inputs, outputs,
training questions and decision rules stay fixed. Refit the coefficients
and calibration on the updated **development** examples.

All 2,160 assignments, sets of records actually opened and answer keys
matched the first run. The candidates changed on 24 requests. Each
went from no page cue to a qualified candidate list. Sixteen contained
all the required records. These counts include repeat presentations.
In the two later books, two extra ordinary requests reached a page.
One had an answer and the other did not. The upper bound on complete
sets rose from 57 to 58 out of 100. The original procedure still
opened 18 complete sets in 26 attempts. The learned selector at the
same byte cap went from 18 of 20 to 17 of 19.

The vector methods changed more. At the same cap, ranking by the
difference between two predicted questions now gave 20 complete sets in
20 openings. The earlier run gave 12 in 20. Ranking by predicted questions
alone gave 19 of 20. Ranking by document bodies gave 13 of 18. These are
pooled budget comparisons, where the reader gets to see the entire
batch of scores. At the fixed threshold the difference method opened
only twice in ordinary use. At twice the byte cap it delivered 32 complete
sets, eight openings for absent details, and one partial set. It still
missed the [decision criteria](ANTICIPATE.md#fixed-reading-procedure).
To separate training from selection, swap just the candidate rows for
the earlier six books and Ink, leaving Dune and Pool fixed. The difference
method gets 12 of 20 with the old training rows on **either** test export,
and 20 of 20 with the new training rows on either. Seven newly eligible
ordinary training examples can reverse which method looks best.
This replay uses the same stories and cannot count as an independent
win. The alternatives remain outside normal chat.

[Combining evidence](SURFACE.md) compares a lexical panel, individual
text similarities and the information two originals can supply together.
It uses the updated exports and leaves the eligibility rules unchanged.

[Sharing repeated timestamps](REPEAT.md) tests how much can be saved
while keeping every record, and checks whether source edits, local
updates and calendar times remain distinguishable.

[Choosing sources on a known page](ORIGINALS.md) holds the subject
fixed and scores the actual original pointers in the owner's response.
It includes two-record questions and plausible requests for missing
details on pages with up to 24 originals. It follows the whole response
through a fixed character budget, then tests whether the agent can find
and quote the right originals after that delivery.
