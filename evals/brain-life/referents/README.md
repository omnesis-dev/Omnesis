<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Can the Brain connect two records through a name?

Suppose a group registers an outing under a nickname. An announcement uses
only the nickname. A later question uses only the original description. Can
the first turn open both the registration and the announcement without
assuming every use of the nickname is about that outing?

The replay writes fictional originals, verified claims, a life overview and
the cue index in an empty SQLite library for each history. It uses the
interactive turn builder including generation, document delivery and citation
checks with a scripted model. It counts full, quotable originals. A pair
earns credit only when both expected originals reach that turn. An old and
a new original together without the expected pair count as a wrong grouping.
A quiet control can still contain a single original. `seen` checks literal
presence in model input, which can include unquotable text. This measures
availability, not the accuracy of a generated answer.

## Running the unmodified reader

From the repository root, use `examples` (18 histories) and `stress` (12 more
controls) to develop an approach. The two separately authored final banks
are now public. Treat them as regression data in further experiments.

```sh
d=evals/brain-life/referents
node --import tsx "$d/trial.mts" examples
node --import tsx "$d/trial.mts" independent
node --import tsx "$d/trial.mts" new
```

Each reports ordinary, reversed arrival order, eight additional unrelated
arrivals, withdrawal of the original source and unfiled arrivals. Neither
experimental selector is installed by default. Apply **one** patch at a time
in a fresh, disposable, set-up checkout. Never run that checkout on real data.
No application build or test needs a patch.

- `git apply "$d/phrase.patch"` tests a shared phrase. Repeat the
  `independent` command. On 60 histories, the unmodified reader exposed
  zero complete pairs of 40, the candidate three, with no wrong pairs.
  Reversal and clutter each gave three and withdrawal and unfiled each zero.
- `git apply "$d/designation.patch"` tests supplied names and predicted
  questions. Use the `new` bank (64 different histories) and the report
  commands below. The baseline for this comparison is the unpatched
  `trial.mts new`.

## Optional manual preparation

These commands use a separate, empty, owner-only directory for each phase.
The dry step freezes the inputs. An explicit live step makes **64 paid
calls per phase**. The caller supplies an absolute path in `guard` to
an executable that returns success only while spending is allowed.
The live option is disabled in tests and CI. A started position, including
an interrupted one, is never retried in the same directory. Missing
positions contribute no labels. Resume with the same live command.

```sh
root=$(mktemp -d)
mkdir -m 700 "$root/extract" "$root/predict"
for phase in extract predict
do
  node --import tsx "$d/manual.mts" "$phase" dry new "$root/$phase" || exit 1
done
```

With a configured guard and explicit authorization for both paid passes, run the following commands.

```sh
for phase in extract predict
do
  node --import tsx "$d/manual.mts" "$phase" --manual-gpt-6-luna new "$root/$phase" "$guard" || exit 1
done
```

Report from the same directories, offline, with the designation patch applied:

```sh
node --import tsx "$d/manual.mts" extract report new "$root/extract"
node --import tsx "$d/manual.mts" predict report new "$root/predict"
node --import tsx "$d/manual.mts" both report new "$root"
```

The first phase sees only old facts and must return a subject and a name
copied from the same fact. The second sees the old facts and new originals,
then proposes future questions using an exact shared name. Neither sees
the actual question or labels. Agreement requires the same earlier claim
and exact name. Predicted text cannot earn a citation. The `both` report
also rotates labels by one history (`shifted`) and repeats the comparison
with independently read labels (`second` and `raw`).

## Decision

Require at least eight additional complete pairs of 40, at least 90%
precision among groupings, gains under reversal and clutter, no extra
irrelevant or wrong older originals, no loss of the newest originals and no
invalid or withdrawn receipts. Incorrect links with rotated labels or
unfiled arrivals disqualify the second approach.

| Ordinary histories, second bank | Complete pairs | Wrong groups |
| ------------------------------- | -------------: | -----------: |
| Unmodified                      |              0 |            0 |
| Extracted names                 |              6 |            4 |
| Predicted questions             |              7 |            7 |
| Agreement                       |              7 |            4 |

Both methods missed the target. Two independent readers agreed with each
other on all 64 histories and with the original author on 63. Using their
key also gave seven complete pairs. Shifted labels yielded no groups.
The two calls per history cost a combined 1,448,893 input tokens including
cache hits and 34,928 output tokens across all 64 histories. The experiment
supplies prepared labels and verified pages and does not measure real wiki
authoring or the frequency of this problem in use.

## Can the very first turn open one older fact?

A separate, fully scripted check varies the age of earlier evidence from
70 to 268 days. Each page has one or more verified statements. The life
overview includes the first statement of each page, independently of
the question. The scorer requires the original document in the model
input and a current receipt that permits the exact citation. A copy of
the answer in the overview earns no such credit.

Run `node --import tsx evals/brain-life/referents/dated.mts practice`
and repeat with `independent`. In a separate clean worktree, apply
`git apply evals/brain-life/referents/dated.patch` alone and repeat.
The patch tries one older original with an explicit identifier and matching
subject terms, using spare room within the existing limit of three.
The two other experiments here use different patches.

On 28 practice questions the strict version opened six of ten intended
originals without a wrong opening in the ordinary condition. On a new
64-question set, 16 languages, 160 pages and 312 earlier facts, a second
reader agreed with all the reference labels. We required 12 more correct
openings out of 40 in both page orders, eight more with recent distractions
and no extra mistaken openings, leaks after withdrawal or invalid receipts.

Both the baseline and the proposed change opened **zero** of the 40
intended originals under all three conditions. The exact source text
already appeared in the overview for 19. Both opened one unrelated
original under distraction. Neither showed withdrawn text or granted
a receipt for withdrawn evidence, including after the first prompt size
estimate. We left this shortcut out. The test measures the opening context.
The agent can still find evidence on a subsequent search.

## Predict a question before the owner asks

A manual follow-up gives a writer only the saved claims and page headings.
For each claim, predict both a question it can answer and a similar
question it leaves open. Later compare the real question with these two
predictions and the original claim itself. A prediction can suggest an
original to inspect. Only current source text can support an answer.

Use a fresh study directory outside the checkout for each bank. Apply
only the earlier patch in a disposable worktree. The second preparation
command spends model quota and requires explicit authorization and the
executable guard described above. Prime a separate vector cache with the
[pinned local embedder](../archive/). Comparing saved vectors runs offline.

```sh
d=evals/brain-life/referents
git apply "$d/earlier.patch"
bank=earlier-development
node --import tsx "$d/prepare.mts" dry "$bank" "$root"
node --import tsx "$d/prepare.mts" --manual-gpt-6-luna "$bank" "$root" "$guard"
node --import tsx "$d/prepare.mts" report "$bank" "$root"
node --import tsx "$d/lookups.mts" prime "$vectors" "$loopback" report "$bank" "$root"
node --import tsx "$d/lookups.mts" compare "$vectors" - report "$bank" "$root"
git apply -R "$d/earlier.patch"
```

Development used `earlier-development` and `dated-practice`. On a separate
`earlier-fresh` set of 96 questions in 16 languages the writer produced
389 accepted predictions for 523 facts. The preselected comparison required
16 additional correct openings in ordinary and reversed page order and
10 in a crowded brief, with no additional mistakes. The main method
required the claim and its forecast to agree and favored the answerable
question over its foil. It opened 10 of 64 intended originals and two
unrelated ones. A direct match to the claim body opened 54 with 34
mistakes. A very close match opened 15 with no extra errors. All eight
methods withheld withdrawn evidence before and during delivery. None
qualified. The overview already included the exact text of 33 targets
without the right to cite them. This is a test of access to the original,
not a grade of what the model understood. No embeddings were computed
on the interactive path.

The distinction between predicting and recognizing a future need follows
[Prospective Memory for Proactive LLM Agents](https://arxiv.org/abs/2611.05731).
[HUSH-Bench](https://arxiv.org/abs/2606.06055) motivated including cases where
a plausible memory ought to remain closed.
