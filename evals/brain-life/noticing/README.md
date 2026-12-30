<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Which records should the Brain read together?

A planner should suggest a pair when learning both facts changes a specific
decision. A similar title alone can point to a different event. These
fictional histories include deliberately quiet windows where the best
result is no suggestion at all. The assignment is to choose records for
a full read. No preview, plan or score counts as verified evidence.

## Check the current planner without a model

```sh
d=evals/brain-life/noticing
node --import tsx "$d/trial.mts"
node --import tsx "$d/trial.mts" --transfer
node --import tsx "$d/trial.mts" --challenge
node --import tsx "$d/trial.mts" --references
node --import tsx "$d/trial.mts" --switches
node --import tsx "$d/trial.mts" --switches --reverse
```

Each run inserts fictional originals into a clean SQLite database and
uses the gateway's reflection planner, including the history of recent
comparisons. Compare 31 practice histories, 40 transfer histories and
72 further histories separately. The busier versions put several histories
together with unrelated records. `--trace` is for the practice set only.

## Does a shared identifier justify attention?

`--references` adds 56 histories, 373 originals and eight languages.
Two independent readers recovered all 28 pairs and 28 quiet histories
without the labels. `--switches` changes the body of just one record
in each of 32 stories in seven languages. Both records keep the same
identifier. The new text either establishes or breaks the practical
connection. A reader who saw just one version of each story recovered
all 32 labels, and a separate reader recovered all 32 opposite labels.

Each version gets its own database. When several histories share a window,
keep the same neighbours and separate the two versions. `bothVersions`
counts windows where the first shortlist exactly matches the intended
pairs **before and after** the edit. `--reverse` reverses the insertion
order and preserves source dates. The trial also withdraws an original
from every intended pair and checks that no suggestion includes it.
[Query-time joins](https://arxiv.org/abs/2606.15971) motivate trying a
shared key. [CUE-R](https://arxiv.org/abs/2604.05467) motivates changing
the context to test whether it affected the result.

The ordinary planner found zero pairs on these two sets. An exploratory
matcher spent up to sixteen short reads across sources to find a common
code inside two original bodies. An initial rule found three of 28 pairs
in four offers. A second rule that also considered multipart identifiers
found five pairs in six offers on the same set. On the changed stories
it found six pairs in ten offers and got both versions right on just three
of 32 stories. Four unnecessary proposals exceeded the limit of one.
These rules stay outside the product. A shared identifier can be a useful
search clue even when it is a poor reason to suggest a connection.

## Compare inspection strategies manually

Each bank uses one authorized model call per assigned condition per history.
The pilot and practice banks are for development. The two independent
comparisons are frozen here for reproducibility. Use new histories for any
future qualification.

| Bank        | Histories | Expected pairs | Quiet histories | Calls |
| ----------- | --------: | -------------: | --------------: | ----: |
| pilot       |        12 |             10 |               4 |    36 |
| independent |        72 |             62 |              24 |   216 |
| practice    |        31 |             23 |              11 |    93 |
| replication |        80 |             64 |              32 |   480 |

The first comparison gives a reader titles alone, titles with short
openings, or openings after adding 24 unrelated records. The replication
compares the same openings, an additional instruction to check whether
removing either record would change the conclusion, and that instruction
plus exact quotations. It repeats all three with 24 unrelated records.
Practice omits the busy conditions. Order reverses on alternate histories.

The sample takes at most 12 items per age band across two weeks, mixes
sources, reserves room for earlier context and presents up to 16 items
within 4,096 serialized UTF-16 units before substituting neutral labels.
The excerpt limit is 164 units. The questions, reference pairs, author
reasons and original identifiers stay outside the model input.

First freeze the assignments. Use a different empty directory per bank.

```sh
d=evals/brain-life/noticing
bank=pilot
root=$(mktemp -d)
node --import tsx "$d/manual.mts" dry "$bank" "$root"
```

The following explicit opt-in spends model quota. Set `guard` to an absolute
path to a program that exits successfully only when another call is
authorized. Tests and CI cannot run this step. Resume using the same
directory. A started call is never attempted twice in that directory.

```sh
node --import tsx "$d/manual.mts" --manual-gpt-6-luna "$bank" "$root" "$guard"
```

Recompute scores from the saved responses without model access.

```sh
node --import tsx "$d/manual.mts" report "$bank" "$root"
```

Precision is useful pairs divided by offers. Recall is useful pairs divided
by expected pairs. `exposed` measures how often both records could be seen.
A completely correct history needs every expected pair and no extras.
Requests for unknown labels, reusing IDs or requesting too many records
cost offers and earn no hits. An unverifiable quote costs a proposal.
An interrupted run earns no positives or quiet credit. Token fields separate
uncached input, cached input and output. Count all three when comparing cost.

## Observations

On the first independent bank, the deterministic planner found none of 62
pairs. The headings condition found one in one offer. Short openings found
56 in 70 offers, yet stayed quiet on only 13 of 24 negative histories.
With unrelated records, 56 pairs could still be seen. The reader found
48 in 71 offers and stayed quiet on eight negative histories. We required
at least 80% quiet on ordinary histories in addition to precision of 75%
and a recall gain of at least 25 percentage points over both baselines.

For replication, require 80% quiet in both settings, precision of at
least 80% on ordinary histories and two thirds with distractors, recall
gains over the planner of at least 25 and 10 percentage points respectively
and no malformed plans. Where the ordinary prompt misses its quiet target,
the stricter instruction must improve it by at least ten percentage points.
Select among passing stricter prompts by ordinary recall, then total tokens.
The plain prompt cannot pass on replication alone.

On the fresh replication set, each row covers 80 histories, 64 useful
pairs and 32 quiet controls. Every condition finished. Independent
readers agreed on every target. All trials used `gpt-6-luna`.

| Instruction              | Useful / offered | Quiet | Useful / offered with distractions | Quiet with distractions |
| ------------------------ | ---------------: | ----: | ---------------------------------: | ----------------------: |
| Short openings           |          55 / 77 |    15 |                            46 / 73 |                      14 |
| Name the consequence     |          34 / 38 |    30 |                            37 / 45 |                      25 |
| Also quote both openings |          36 / 40 |    29 |                            29 / 35 |                      26 |

The last instruction alone met all criteria. With distractions it cleared
the quiet threshold by one history. That condition saw both halves of
63 out of 64 connections. Seeing the sources leaves a considerable
judgment problem. Across the two quoted conditions, 160 calls cost
1,875,404 input tokens including cache hits and 48,681 output tokens.
These are manual evaluation costs, including the model harness.

The title planner has since learned to withhold pairs when both titles
contain different identifiers with no match. On the 31 practice histories
this kept three useful proposals and reduced total offers from 14 to nine.
The number of quiet controls passed went from three to seven of eleven.
The other four sets showed no change. The saved practice plan belongs
to the earlier planner. Sealed reports reject changed inputs.

The original four selection runs used an earlier planner which allowed
unrelated reference numbers to share a comparison slot. To reproduce
those sealed plans, apply `reference-control.patch` in a disposable
worktree and reverse it immediately afterwards. The replay checks the
whole plan including the planner output, even when the model input did
not change. Leave that patch out for all subsequent studies.

## Follow a lead through to the saved observation

To reproduce this first follow-up in a disposable worktree, apply
`git apply evals/brain-life/noticing/optional.patch` on its own. It
restores the earlier assignment and the optional preview tool. Undo it
with `git apply -R evals/brain-life/noticing/optional.patch` afterwards.

The first manual follow-up compares the same Noticing runtime with and without
the preview offer. It uses 40 fresh histories across eight languages.
Each receives both treatments in alternating order. The windows contain
280 fictional records, with 20 valuable connections and 20 quiet controls.
A separate reader assigned the same pairs and controls without the key.

The harness runs the real Noticing prompt, lexical index, read tools,
receipt checks and observation writer on an in-memory database. It removes
SQL and URL lookup because these examples include neither analytics tables
nor links. It substitutes a manual single-action transport with a maximum
of eight model calls per pass, including the final response. There is
no scheduled wake, morning delivery, semantic index or decision service.
The dry run uses scripts only, writing one note in each of 62 practice runs
to prove both paths. These writes never count toward quality.

```sh
d=evals/brain-life/noticing
root="$(mktemp -d)/study"
node --import tsx "$d/pass.mts" dry "$root"
```

Only with explicit approval to spend model quota, supply an absolute
executable guard that succeeds only when another call is allowed.
Use the same checkout and location throughout. A started pass cannot retry.

```sh
node --import tsx "$d/pass.mts" live "$root" "$guard" 80
node --import tsx "$d/pass.mts" report "$root"
```

Credit requires a saved note referring to exactly the intended pair,
both complete bodies, exact quoted text from each source, and a check
for existing observations. This measures support structure. The separate
`review` command emits only the fictional records and scrambled notes for
a reader to judge the meaning of each claim without the treatment or key.
An interruption cannot earn a hit or a correct abstention. The planned
thresholds are four additional supported notes, 80% precision, 18 quiet
controls, no new quote errors and at most two interruptions. Input may
grow by at most 60%. For promotion, a blind reading must also find 80%
useful notes and no unsupported assertion.

## Test the choice of what to read separately from the decision to save

The earlier optional tool was seldom chosen. On the 40 histories it
helped save one structurally valid note. Neither blind reviewer judged
the connection supported by the two records. The ordinary agent saved
nothing. That is a miss even though both citations and quotes matched.

Four exploratory comparisons reused ten practice cases, six with a
connection worth noticing and four quiet. Each comparison ran both the
ordinary agent and a candidate. Exact notes here require matching both
originals and both quotes. They have no independent usefulness grade.

| Candidate on the same practice cases | Pairs read | Exact notes | Other notes | Calls | Input including cached |
| ------------------------------------ | ---------: | ----------: | ----------: | ----: | ---------------------: |
| Ask to inspect a sample first        |        6/6 |           0 |           0 |    43 |                710,951 |
| Include it with the duplicate check  |        6/6 |           1 |           2 |    44 |                765,649 |
| Split the work into two decisions    |        4/6 |           1 |           0 |    15 |                193,897 |
| Require evidence before deciding     |        3/6 |           3 |           0 |    15 |                194,823 |

The last approach asks the model to choose two records and a possible
counterexample search. The harness performs one search and requests both
originals. On two successful reads, a second decision asks for exact
passages, scope, consequence and whether to save. A negative answer,
uncertain identity or no concrete effect ends the run quietly. The
regular observation writer checks the proposed note. An accepted write
can still make a false inference. No delivery to the owner is simulated.

The default `pass.mts` command now runs this last comparison. Its preview
is available only inside the evaluation on freshly populated fictional
records. Use the unmodified checkout, a new private root and the same
authorization requirements as above. The first line runs 62 scripted
checks, including deliberate writes on negative histories. The next two
lines are paid runs. On an interruption, count the reserved attempt as
a miss and resume at the next position using the same directory. The
last two commands only read the study. Keep the shuffled review file
separate from model inputs.

```sh
d=evals/brain-life/noticing
root="$(mktemp -d)/study"
node --import tsx "$d/pass.mts" dry "$root"
node --import tsx "$d/pass.mts" live "$root" "$guard" 80
node --import tsx "$d/pass.mts" live "$root" "$guard" 16
node --import tsx "$d/pass.mts" report "$root"
node --import tsx "$d/pass.mts" review "$root"
```

The `weeknight` comparison uses 384 new records across eight languages in
48 histories, half quiet. A second reader agreed with 47 labels and a
third with all 48 before evaluation. Both conditions see each history
in alternating order. The two-decision candidate must gain at least five
supported useful notes, keep precision and usefulness at 80% or more,
leave 22 of 24 quiet histories quiet, introduce no unsupported assertion
or incorrect quote and stay within 1.6 times ordinary input. At most
two interruptions are allowed across both arms. Two readers unaware
of the assignment grade each note against the full history. A third
breaks disagreements. This is a deliberately balanced sample, so its
precision does not predict the rate of interruptions for a real owner.

The separate measurements of initiative and evidence selection draw on
[MemCog](https://arxiv.org/abs/2605.28046). The test of whether the earlier
fact still applies follows [Proactive Memory for Event-Driven LLM Agents](https://arxiv.org/abs/2610.36967).
The cost comparison follows [The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory).

On all 96 assigned passes one ordinary pass was interrupted and counted
as a miss. No reserved call was repeated. The table includes the cached
portion in input. Token counts cover calls with receipts. Grounded and
useful requires both the structural check and the independent reading.
Both readers agreed on all 17 notes.

| Criterion                           |  Ordinary | Two decisions |
| ----------------------------------- | --------: | ------------: |
| Read both intended bodies, of 24    |        10 |            10 |
| Saved notes                         |         8 |             9 |
| Exact cited pairs with both quotes  |         6 |             8 |
| Supported and useful, on target     |         6 |             8 |
| Unsupported assertions              |         1 |             0 |
| Quiet controls without notes, of 24 |        22 |            23 |
| Read operations returning a record  |       113 |            49 |
| Model calls                         |       188 |            72 |
| Input tokens                        | 3,164,541 |       965,895 |
| Output tokens                       |    30,583 |        11,532 |

The shorter method gained five useful notes and lost three. It failed the
predeclared minimum net gain of five. It remains a benchmark experiment.
It saved input, but the main limitation was finding both sources. Neither
method did that in more than ten positive histories. Earlier single-turn
results on different banks measured a plan to read and cannot establish
that a full Noticing run delivers the same recall.

## Try more than one explanation before writing

On the separate `supper` bank the model can propose up to two pairs from
numbered openings. It searches for exceptions, opens all members of the
pairs and chooses at most one connection after reading the originals.
[Go beyond one search](https://arxiv.org/abs/2609.07050) motivates the
competing explanations. [MemoProAgent](https://arxiv.org/abs/2610.22671)
and [When to Assist and What to Suggest](https://arxiv.org/abs/2610.40611)
motivate measuring both the benefit and how often the agent should have
stayed quiet.

Two independent authors contributed 24 histories each. The 432 records
cover six languages. Two other readers recovered the intended pairs and
abstentions before evaluation. Every history ran in both conditions.
Both stop at the first successful write. The earlier `weeknight` study
allowed a final acknowledgement. Use the same commands as above with
`supper` before the mode and a fresh directory, for example

```sh
root="$(mktemp -d)/study"
node --import tsx "$d/pass.mts" supper dry "$root"
node --import tsx "$d/pass.mts" supper live "$root" "$guard" 80
node --import tsx "$d/pass.mts" supper live "$root" "$guard" 16
node --import tsx "$d/pass.mts" supper report "$root"
node --import tsx "$d/pass.mts" supper review "$root"
```

| Criterion                               |  Ordinary | Two explanations |
| --------------------------------------- | --------: | ---------------: |
| Read both intended sources, of 24       |         4 |               24 |
| Saved notes                             |         1 |               31 |
| Cited intended sources with both quotes |         0 |               21 |
| Supported, useful and on target         |         0 |               16 |
| Unsupported notes                       |         0 |                6 |
| Quiet controls without notes, of 24     |        23 |               14 |
| Reads returning a document              |        91 |              126 |
| Model calls                             |       171 |               95 |
| Input tokens including cache            | 2,872,306 |        1,332,087 |
| Output tokens                           |    24,550 |           24,246 |

All 96 assignments completed. Two masked reviewers agreed on 30 of 32
notes, with a third deciding the two disagreements. Reviewers found
19 supported and useful notes in the new condition, three outside the
intended pairs. Those three receive no credit. Even two exact quotes
can support a bad inference about how the facts relate.

The preset thresholds required five extra useful supported notes, both
sources read on at least 80% of positive histories, no unsupported notes
or faulty quotes, 22 quiet controls, at most two interruptions and no
more than 1.6 times ordinary input. The candidate gained 16 qualifying
notes without losing any, yet it missed both the factuality and quiet
requirements. It stays outside the runtime. These results do not
estimate precision on other histories or after the morning recheck.

## Can a second reader reject an unwarranted inference?

We scored the same 49 stored notes from the two preceding experiments
against their original independent judgments. This conditions on notes
the writer actually saved. It cannot recover a missed note. One proposal
had just one original. We kept it to test whether a reviewer would pass
a single-source note. Each method saw each note once. The two pairs of
methods used 196 calls to the same model in total. The readers never saw
the judgments.

| Review                                     | Kept | Qualified | Unsupported | On quiet histories |
| ------------------------------------------ | ---: | --------: | ----------: | -----------------: |
| None                                       |   49 |        30 |           7 |                 13 |
| Direct support and usefulness              |   42 |        28 |           5 |                 10 |
| Require every condition and both originals |   10 |         8 |           0 |                  1 |
| Look for an objection in the citations     |   29 |        21 |           2 |                  5 |
| Also check adjacent openings               |   33 |        25 |           2 |                  4 |

A qualifying note needed both intended originals, factual support and a
useful consequence. Quiet and unsupported counts can overlap. The strict
review kept only eight of 30 qualifying notes. Nearby openings could
disprove a link, never supply a missing premise. Showing them recovered
four useful notes on balance but left two unsupported ones. No strategy
met the requirement of zero unsupported notes and retention of at least 12
and five qualifying notes in the respective experimental arms. These
readers stay outside the product. [Relevance Does Not Imply Applicability](https://arxiv.org/abs/2609.33304)
and [MemSafe](https://arxiv.org/abs/2609.32269) motivate checking both
the scope and the sufficiency of the original evidence.

For a new comparison, start with a completed generation run. Keep each
study in its own private directory. For the two-explanation run set
`bank=supper` and `prefix=supper`. For the two-decision run use
`bank=weeknight` and an empty `prefix`. Quotes bind to the records in
the chosen bank. The opaque identifier joins each proposal to its
original judgments. Use the unchanged export from that run.

```sh
d=evals/brain-life/noticing
mkdir -m 700 "$basic" "$more"
node --import tsx "$d/pass.mts" $prefix review "$root" > "$basic/review.json"
cp "$basic/review.json" "$more/review.json"
node --import tsx "$d/adjudicate.mts" dry "$bank" "$basic"
node --import tsx "$d/adjudicate.mts" objections dry "$bank" "$more"
```

Dry mode only plans the calls. The explicit model modes below incur
cost. Use the same absolute quota guard as for generation. Interpret
votes only on a complete report. Missing replies and malformed replies
both count as invalid.

```sh
node --import tsx "$d/adjudicate.mts" --manual-gpt-6-luna "$bank" "$basic" "$guard"
node --import tsx "$d/adjudicate.mts" objections --manual-gpt-6-luna "$bank" "$more" "$guard"
node --import tsx "$d/adjudicate.mts" report "$bank" "$basic"
node --import tsx "$d/adjudicate.mts" objections report "$bank" "$more"
```
