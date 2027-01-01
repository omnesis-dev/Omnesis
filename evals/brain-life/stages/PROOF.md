# When a small edit changes the answer

A fact can be true in one record and false in a virtually identical
one. This evaluation asks whether a model would let either version
support a particular claim filed under a particular wiki heading.

The fixture contains 48 independently authored synthetic pairs in seven
languages. The same claim and heading recur in both halves. A small
change in a witness or its surroundings should reverse the verdict.
Some headings add a relationship the sentence never mentions.
Twenty-three pairs require two sources. The first source may establish
something that the second qualifies. Each quotation is the only
authorized passage in its part. Surroundings can limit its meaning.

## Design

Odd identifiers form the first bank. Even identifiers form a separate
replication. Within a bank the runner mixes the conditions and verdicts
in an order fixed before inference. Each call receives one member of a
pair. The other member, expected answer, grading note, skill label and
identifier stay out of the input. Both conditions use the gateway's
actual contextual request builder and positive-verdict decoder. This
isolates the first judgment under structured output, without the
production repair attempt, retrieval, cache of past verdicts or writing a page.

- **Current** asks the existing semantic and placement questions.
- **Challenge** first decomposes factual and placement obligations. It
  records the narrower licensed proposition for each and looks for a
  compatible exception. The program checks whether the listed segments
  account for the two assessments separately. A gap can withhold a
  positive verdict. It can never turn a negative into a positive.
  Matching segment IDs establish which evidence the verifier selected.
  They do not prove that its interpretation is right.

The unit of success is one correctly distinguished pair. Report each
bank separately, accepted false claims, accepted true claims, invalid
responses and token costs. An unavailable or invalid call loses its
pair even if that prevented an unsafe acceptance. Counting silence as a
correct rejection would reward a broken verifier. Also report whether
any gains are spread across languages and single- versus two-source
examples. Keep the original implementation if the challenge only helps
one bank, adds false acceptances, or merely trades lower recall for more
abstentions. A tiny improvement is weak evidence for spending more on
every background check. This is a diagnostic, not deployment validation.

The decomposition and exposure of source obligations draw on
[Decomposed Entailment](https://arxiv.org/abs/2608.05823) and
[Decompose-and-Formalise](https://arxiv.org/abs/2601.19605).
The paired near misses were motivated by work on
[document-grounded factuality under paraphrases](https://arxiv.org/abs/2611.16264)
and [distinguishing reported speech from endorsement](https://arxiv.org/abs/2606.21666).
These are original cases and a new decision rule. They do not reproduce
the papers' systems or establish that their results transfer.

## Running the study

Use a new absolute private directory outside the repository, with one
empty subdirectory per bank. Dry assembly and report reading invoke no
model. The manual condition uses the installed Codex CLI and a local
executable that authorizes each new paid call by exiting with status
zero. Its argument is a path, never a token. CI and tests cannot opt in.

```sh
f=evals/brain-life/stages/proof.mts
for bank in first second
do
  mkdir -m 700 "$run/$bank"
  node --import tsx "$f" dry "$bank" "$run/$bank"
  node --import tsx "$f" --manual-gpt-6-luna "$bank" "$run/$bank" "$guard"
  node --import tsx "$f" report "$bank" "$run/$bank"
done
```

Keep the code and questions fixed between banks. The runner binds the
plan, requests, output schemas and response files. A reservation without
a usable response stays missing. Keep transcripts and local paths out
of version control.

## Results

Two independent model readers checked all 96 synthetic filings without
the key before the run. Their first reads matched 95 and 89 author
labels. We narrowed seven headings or other contextual implications
and had two fresh readers check the frozen set. Both matched all 96.
This is a check for avoidable ambiguity in the fixtures.

GPT-6 Luna completed all 192 requests. Replaying the saved judgments
gave the same reports. Each row has 24 supported and 24 unsupported
filings. The invalid replies below count as failures.

| Bank   | Condition | True accepted | False accepted | Both correct | Invalid | Fresh input | Cached input | Output |
| ------ | --------- | ------------: | -------------: | -----------: | ------: | ----------: | -----------: | -----: |
| First  | Current   |            23 |              8 |           15 |       0 |     300,850 |      259,135 |  8,744 |
| First  | Challenge |            19 |              4 |           15 |       2 |     351,521 |      215,040 | 21,060 |
| Second | Current   |            23 |              7 |           17 |       0 |     242,730 |      320,256 |  8,019 |
| Second | Challenge |            15 |              1 |           15 |       1 |     128,730 |      440,832 | 21,291 |

The proposed check avoided 10 mistaken approvals while losing 12 valid
ones. It gained eight complete pairs and lost ten. Output rose from
16,763 to 42,351 tokens. Most input was CLI overhead, and cache reuse
varied even within this one study. Total tokens rose from 1,139,734 to
1,178,474.

| Complete pairs             | Current | Challenge |
| -------------------------- | ------: | --------: |
| One source                 |   16/25 |     18/25 |
| Two sources                |   16/23 |     12/23 |
| Only the framing changed   |     5/9 |       3/9 |
| The selected words changed |   27/39 |     27/39 |
| English                    |   15/24 |     18/24 |
| German                     |     3/4 |       1/4 |
| Spanish                    |     3/4 |       3/4 |
| French                     |     2/4 |       3/4 |
| Italian                    |     3/4 |       1/4 |
| Japanese                   |     3/4 |       2/4 |
| Portuguese (Brazil)        |     3/4 |       2/4 |

Four pairs per language outside English are too few for language-level
conclusions. On these cases a compulsory counterexample was a poor
trade for cross-source recall. Keep this procedure in the evaluation.
[The next study](ORDER.md) tests whether changing the representation of
the same evidence can help without requiring a separate support record.
