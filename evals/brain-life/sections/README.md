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
