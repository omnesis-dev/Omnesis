# Which route finds the right originals?

[Cost-sensitive store routing](https://arxiv.org/abs/2603.15658) suggests
testing both costs and the best possible route for each question.
[Learning to meta-control](https://arxiv.org/abs/2611.01747) and
[MARS](https://arxiv.org/abs/2610.23583) motivate learning from the
results of older requests. Here we can replay every action. We also
simulate learning from only the action taken on each request, using
[doubly robust estimation](https://arxiv.org/abs/1103.4601) and a
[small policy tree](https://arxiv.org/abs/1810.04778). No owner history
is collected. These are manual, offline comparisons.

```sh
NODE_ENV=test node --import tsx evals/brain-life/pockets/run.mts
```

Each library holds a different fictional life with 12 pairs of
similar but distinct activities. Each activity has two older notes.
One explains how the user describes it and the other contains a
practical detail. The life overview and supporting pages come from
scripted claims over these same notes. The verifier is scripted.
Publication, cue indexing, first owner turn, search, reads, prompt
rendering and receipt checks use the gateway code. No model, remote
service or embedding index takes part. Each request starts fresh.
An unrelated note in every pair can also compete in search.

A named question needs the detail. A question by description needs both
the identifying note and the detail. The ambiguous question needs both
possible sets. Missing questions have no complete answer and earn no
success. Reading something on them is a cost, not a wrong answer. The
seven requests in a pair are correlated. Two independent model readers
per story judged the questions in shuffled order given the original
notes. All 504 readings agreed with the intended subject or lack of
information. This does not certify every word of the supplied wiki.

## The first search

Compare four routes on identical frozen inputs. Everyone pays for the
same first prompt. Its original deliveries are scored independently.
Use only the visible directory, named pages and titles in displayed
observations for identifying pages. The scoring records and model
training labels never enter a request.

- Direct requests at most six originals with one owner recall.
- Guided adds the top visible page title as a search phrase unless the
  question already names it. This can increase internal searches.
- Wiki opens the top page with a batch read and follows its displayed
  supporting references with a second batch. Require original evidence
  throughout, even when a setting might permit trusting a verified page.
- Pair tries two visible pages and their supporting originals. If only
  one is visible, follow that one. All methods fall back to direct when
  no page is selected.

A simple comparison uses direct for a literal title, wiki for matches
in an observation and guided otherwise. The oracle knows the reward of
each action for that request. It never runs on behalf of a user.

One successful proof earns 1. Charge 0.03 per tool call, 0.008 per
internal text search, 0.003 per document including pages and 0.02 per
10,000 bytes of serialized tool response. These are declared tradeoffs,
not measured user preferences, latency, token counts or billing rates.
Report counts and bytes independently. Do not give extra credit for a
partial answer. The score does not measure human usefulness.

Use libraries A and B for learning. A deterministic hash of the question
selects one of four actions with nominal probability 1/4. The simulated
log contains only that reward, nine structural indicators, a choice and
a fold. Keep both subjects and all questions from one pair in the same
fold. Estimate each action's reward in the other three folds, then
correct the observed action with its inverse probability. Fit a decision
tree up to depth two. Each split costs one successful proof and each
side needs four observations per action. Compare with the same search
over trees using all rewards. These indicators, prices and thresholds
were set before running the complete study. A few development queries
were used to check the harness.

Evaluate both fixed trees on library C. To justify live use, a learned
rule must first beat all fixed methods and the simple rule on later
utility, with no new missing proof against direct and at least 10% less
response data or 10% more complete proofs than direct. Then it needs
independent replication on a different collection, including incomplete,
stale and crowded libraries. A positive result with supplied summaries
cannot establish what an unassisted writer will remember.

## New subjects and a separate writer

Libraries D, E and F introduce 30 more pairs, six additional collections
of timing conditions across ordinary and busy views, and 270 requests.
These include 60 questions by name requiring a second fact from the
identifying note. Half the 60 unanswerable controls also name the
subject directly. There are 30 ambiguous requests. The subjects come
in seven languages. Two independent model readers per question saw
the records and shuffled questions without keys. One missing question
was actually answerable by role. We corrected it and 11 other wording
issues. On a fresh shuffled reading both new readers matched all 270
labels. Both raised the same possible exception on a return instruction.
We removed the conflicting background sentence before freezing. These
judgments concern subject choice and answer availability. They do not
measure the precision of a response or prove a minimal evidence set.

At the ordinary 8,000-character limit replay the lookup with real
gateway reads from an in-memory library. Also try a short 2,000-character
limit and, separately, a busy week made by bringing half of the other
subjects forward in time. Repeat with the other half, keeping every
asked-about episode old. Navigation links are added to selected pages.
Check exact body delivery, read authority and quote resolution for
every required original the agent received. Do not give the writer
any future question. Check for duplicate titles, source bodies and
questions across all six libraries.

The second condition uses an independent manual writer. It gets an
existing title and its two records, can retain or omit each and must
supply a literal excerpt for each assertion. Another pass sees the
resulting statements and picks up to ten pages to summarize. It has to
refer to a specific retained assertion for each. Unmatched excerpts
or references drop out. This is a controlled writer experiment. The
source grouping is given, and the support verdict is scripted. A
matching quote can still support a poor interpretation.

Set the initial screening criteria on A–C before scoring D–F. In
each ordinary condition require complete evidence for at least 20%
of the 180 unambiguous questions and for at least 80% of all openings.
Allow at most 12 openings on missing facts and one on a question
where both projects fit. Require zero unrelated projects on answerable
questions. Report pressure runs separately. These are exploratory
quality criteria, never CI thresholds. They do not replace evaluating
the responses. Further changes after seeing D–F need a new test.

## A second test of automatic reading

Choose the conservative two-record policy before writing three more
libraries. Require one exact visible title, the complete pair, and at
least two fifths of the remaining question terms in the two verified
observations. The titles, contents and meaning of questions in the new
set stay unknown until this choice. A–F are now development sets.

In G, H and I test both types of supplied and machine-written pages if
available. Demand complete evidence before any model request on at least
one in five of the 180 unambiguous questions and four of every five
openings. Now _all_ 60 missing questions include an exact title, twice
as many as D–F. Allow at most 12 unnecessary openings there, at most one
on a question with two valid referents and no unrelated subject on a
question with a known answer. Report the same results with a short life
overview and on a crowded week. Report how many documents enter the
prompt, how many of them are required and what this costs in bytes.
Confirm results on actual owner turns before enabling the change. The
criteria govern this experiment and do not block correctness tests.

## Observations from the two-record experiment

On G–I the rule opened 60 sets with supplied pages, including
50 complete answers and 10 for missing details. With independently
written pages it opened 58 sets, 44 complete and 14 for missing
details. Of 116 documents sent, 59 were required. The added text cost
58,589 bytes. In a busy week that fell to 25 complete among 33 openings.
The reader missed both the required precision and the limit on unnecessary
reads with the machine-written pages. Neither version opened a competing
subject in the ordinary replay. Neither helped questions by description.

We then asked GPT-6 Luna about the **58 questions selected by this rule**,
once with those originals already open and once after a direct search.
Two independent readers agreed on all 78 anonymous responses eligible
for substantive review. They required a complete answer, no unsupported
fact and sufficient literal excerpts. Requests to read more, guesses
without complete evidence and requests for clarification were scored
separately. Both methods received 44 answerable questions.

| On those questions              | Automatic | Search |
| ------------------------------- | --------: | -----: |
| Answer with sufficient evidence |        38 |     34 |
| Guess on 14 missing details     |         4 |      2 |

This is a selected subset, not the success rate of either approach on
the whole library. A simulated second lookup when requested by the first
method left 38 successes and raised guesses to five. This version stays
outside the gateway.

## Repeat the comparison

The default checkout runs the normal gateway. In a disposable worktree,
apply the optional experiment for the second run. The following commands
make no chat requests.

```sh
d=evals/brain-life/pockets
node --import tsx "$d/replay.mts" later-supplied
git apply "$d/automatic.patch"
node --import tsx "$d/replay.mts" later-supplied
```

For the manual writer comparison, make a private directory outside
the checkout. The three stages share the same parent. Use the matching
bench model and an executable quota guard that exits nonzero to stop.
The middle invocation in the loop **spends tokens**. Dry and report
are local. Do not run with private records.

```sh
study=$(mktemp -d)
for bank in later-pages later-overviews later-first; do
  f="$d/writer.mts"
  if [ "$bank" = later-first ]; then f="$d/first.mts"; fi
  mkdir -m 700 "$study/$bank"
  node --import tsx "$f" dry "$bank" "$study/$bank"
  node --import tsx "$f" --manual-gpt-6-luna "$bank" "$study/$bank" "$guard"
  node --import tsx "$f" report "$bank" "$study/$bank"
done
node --import tsx "$d/replay.mts" later-written "$study"
git apply -R "$d/automatic.patch"
```

Use the same names without `later-` for D–F. The unprefixed replay modes
are `supplied` and `written`. Keep the checkout and writer outputs fixed
between planning and scoring. A model run reuses reserved positions and
reports incomplete ones. The first-turn comparison measures these
controlled reader prompts, not unscripted navigation by an owner.
