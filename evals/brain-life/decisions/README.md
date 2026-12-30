<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Can the agent see the whole reason for a decision?

Today an owner can book either recording booth. A previous note says
which equipment will play the recording. A third says what it accepts.
The owner just asks which booth to book. Finding today's offer alone
does not settle the question.

This experiment separates two abilities. Can an editor find all the
premises before the question arrives? Can an owner turn then open the
originals together, with individual citations, before any search?
[LifeArcBench](https://arxiv.org/abs/2612.26010) motivates the everyday
choices. [OptionWorld](https://arxiv.org/abs/2610.28491) motivates
checking whether each premise changes the available options.
[The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory)
motivates measuring the evidence available without a search.

## Editorial comparison

Each fictional episode has a new record and six earlier records aged
30 to 300 days. The editor sees them with their ages, short titles and
subject names. It cannot see the future question, answer, necessary
source positions or rationale. It may link zero to two earlier records.
The three instructions ask it to update the subject, consider the
consequences, or first choose the smallest sufficient set of evidence.

We developed the instructions on 16 episodes. The independent field
study uses 48 new episodes across six languages, with 16 each requiring
one earlier fact, two earlier facts and clarification. Two independent
readers reconstructed the earlier positions for all 48. Every episode
uses all three instructions with order reversed on alternate episodes.
This is one paired study with 48 histories and 144 attempts.

| Field measure                                     |    Edit | Consequences | Evidence first |
| ------------------------------------------------- | ------: | -----------: | -------------: |
| Usable format, of 48                              |      42 |           42 |             43 |
| Exact earlier set, of 32                          |      17 |           23 |             30 |
| No prior selected on unresolved cases, of 16      |      14 |           14 |             13 |
| Unsupported earlier selection on unresolved cases |       0 |            2 |              0 |
| Supported drafts, of usable                       |      34 |           27 |             33 |
| Supported, useful and exact on positive cases     |      11 |           13 |             23 |
| Input tokens including cache                      | 545,084 |      549,452 |        553,052 |
| Output tokens                                     |   5,778 |        4,590 |         17,376 |

The model completed all 144 calls. Sixteen drafts exceeded 170 UTF-16
units and one more failed validation. These earned no credit. Two masked
model reviewers judged the factual support and decision value of all
127 remaining drafts. They saw only the records, drafts and claimed
support positions. A third adjudicated five disagreements. Reviewers
could credit justified conditional explanations even when no decision
was possible. These judgments are fallible.

To recommend the evidence-first prompt we required four more exact
selections than the ordinary edit, at most one extra wrong selection,
at least 80% factual support among usable drafts and no decline in
that rate. It recovered 13 more sets. Only 33 of 43 drafts passed the
support check, compared with 34 of 42 ordinary edits. **The writing
instructions stay in this experiment.**

## Reading the originals

Seed a fresh migrated store for each turn. Publish each old fact separately,
a life overview listing the subjects, and the new statement. Supply
the support verdict as a fixture. Compare the same saved drafts before
and after adding the joint reader. Repeat the comparison with each of
these conditions.

- Publish every valid draft, simulating a verifier that misses errors.
- Publish only supported drafts, using the current entry alone on rejection.
- Keep all sources separate, even when the editor made a connection.

On the preselected evidence-first arm after review, the previous reader
opened no complete sets across 32 positive episodes. The joint reader
opened six, six in reversed insertion and citation order, and four
beside three newer, unrelated announcements. Two of the six ordinary
answers required one earlier record and four required two. On the
ordinary edit and consequence arms it opened three and two sets after
review, respectively. These counts measure readiness to quote, not
the final answer.

The minimum gain was four complete sets on each of the three primary
comparisons. No condition introduced another unwarranted read, partial
group, invalid receipt, stale disclosure on edit, fourth read or overflow
of the 1,350-unit highlights budget. Existing mistakes remain. In the
primary arm both readers opened incidental records on two crowded
turns and two unrelated questions. Forced publication showed why
support matters. Two ordinary edits and three consequence drafts that
failed independent support review could still expose a complete group
of originals.

## Reproduce

Use a clean checkout, a new private study directory and an absolute path
in `guard` to an executable that permits each paid call. Only the explicit
manual command invokes a model. The dry command seals the protocol and
records no responses. The paid step uses `gpt-6-luna`. Resume in the
same directory. Each reservation is single-use.

```sh
d=evals/brain-life/decisions
root=$(mktemp -d)
node --import tsx "$d/prepare.mts" dry field "$root"
node --import tsx "$d/prepare.mts" --manual-gpt-6-luna field "$root" "$guard"
node --import tsx "$d/prepare.mts" report field "$root"
node --import tsx "$d/trial.mts" report field "$root"
node --import tsx "$d/trial.mts" report field "$root" --anonymous > "$root/drafts.json"
```

Each reviewer returns a JSON array with one object per draft. Copy
`key` and supply two booleans. `supported` requires every premise,
identity, scope, time and conclusion to follow from the current record
and the selected earlier records, consistent with all the others.
`useful` also requires material help for a decision or clarification.
Earlier positions start at zero. A reviewer receives only the anonymous
input. A third sees only the disputed drafts without the votes.

```sh
node --import tsx "$d/trial.mts" report field "$root" --disagreements "$a" "$b" > "$root/disagreements.json"
node --import tsx "$d/trial.mts" report field "$root" --reviewed "$a" "$b" "$third"
```

Omit the third file if the first two agree on everything. `practice`
runs the first two instructions and `revision` runs the last instruction
on those same practice episodes. Use a different directory for each.
The input and completion checks bind the protocol, schema, question,
position and arm. Files from earlier harness versions are incompatible.

The reader uses the real context builder, document port, dispatch,
read ledger and quote tool in an isolated in-memory store. It also
measures a source edit before the turn and between count and generation,
and rotates the question to a different episode in the same language
where available. A quote needs its own whole delivered source. A complete
set requires exactly the intended receipts. Busy unrelated reads count
as errors of relevance even when the citation itself is valid. No
real owner's records, model replies, private grades or local paths
are required by the scripted tests.

## Does one changed fact change the choice?

In each pair, the owner's current record and question stay the same.
Only one earlier record changes. Two independent readers checked the
required evidence before evaluation. The editor cannot see the question.
The first comparison used 36 pairs. The second used 48 new pairs.
[Relevance Does Not Imply Applicability](https://arxiv.org/abs/2609.33304)
motivates testing the effect of a change in scope and
[CIGAsk](https://arxiv.org/abs/2609.24290) motivates measuring when the agent
should ask a question.

| Editor                                | Complete evidence when answerable | Quiet when unresolved | Both versions right |
| ------------------------------------- | --------------------------------: | --------------------: | ------------------: |
| Write an evidence-first note          |                             57/60 |                  5/12 |               26/36 |
| Choose original IDs only              |                             58/60 |                  9/12 |               31/36 |
| Choose IDs on the new bank            |                             56/64 |                 18/32 |               28/48 |
| Require that a competing choice fails |                             48/64 |                 28/32 |               32/48 |

Choosing IDs reduced output from 25,124 tokens to 2,783 on the first
bank but still selected a record on three unresolved questions. We allowed
one. On the new bank, considering another choice improved abstention
and lost eight complete sets. Neither reached the required 38 correct
pairs and 31 quiet histories. These are selection scores before any
answer, so neither test justifies an automatic memory or assertion.

## Does agreeing on the originals make a lookup cheaper?

Once the question arrives, can we read fewer records safely? We assumed
the right current record and six plausible earlier records were already
found. This repeated the second bank. The full lookup opened all seven.
The word baseline opened the current record and the two earlier records
with most inverse-frequency term coverage. Agreement opened a shorter
list only if the two editors chose exactly the same nonempty set.
Otherwise it opened all seven. [When Confidence Takes the Wrong Path](https://arxiv.org/abs/2606.22728)
motivates measuring shared mistakes, and
[MemSafe](https://arxiv.org/abs/2609.32269) motivates separating
retrieval sufficiency from answer quality.

| Later answer                               |       All |  By words | Agreement |
| ------------------------------------------ | --------: | --------: | --------: |
| Useful, supported, exact evidence, of 64   |        50 |        24 |        49 |
| With two necessary originals, of 32        |        23 |         3 |        21 |
| Asked for clarification when needed, of 32 |        24 |        30 |        25 |
| Useful and grounded clarification, of 32   |        19 |        21 |        21 |
| Both versions correct, of 48               |        26 |        13 |        26 |
| Unsupported or unhelpful definite answers  |        10 |         7 |        10 |
| Replies with an invalid citation           |         4 |         8 |         5 |
| Evidence characters                        |   122,141 |    55,417 |    86,186 |
| Total input tokens including cache         | 1,091,136 | 1,073,306 | 1,081,454 |

The reader received only the question and actual originals obtained
through the gateway document port and batch fetch. Every citation needed
a delivered ID and an exact quote. Two independent reviewers judged all
233 distinct replies, blind to method. A third resolved eight differences.
Identical inputs within one history shared a single call. The three
columns allocate its cost to each method that would have made it.
The calls actually used 2,621,867 input tokens, including 1,999,488 cached,
and 31,219 output tokens. The two earlier editors cost another 192 calls.

Agreement cut evidence text by 29% and total reader input by less than 1%.
The number of wrong definite answers stayed at ten. It missed our cutoffs of 50 fully
supported answers, 28 abstentions and 35 correct pairs. No invalid
citation earned credit. This does not establish a benefit for an
interactive agent searching a whole library.

### Reproduce the paired comparisons

Use fresh absolute private directories in `$editors` and `$lookups`.
Run the editor first. The manual commands each spend model quota.
Use `alternates` for the first comparison, which stops after the editors.
The lookup requires the second comparison (`contrast`) or the separate
`rehearsal` using practice histories.

```sh
d=evals/brain-life/decisions
mkdir -m 700 "$editors" "$lookups"
node --import tsx "$d/locators.mts" dry contrast "$editors"
node --import tsx "$d/locators.mts" --manual-gpt-6-luna contrast "$editors" "$guard"
node --import tsx "$d/locators.mts" report contrast "$editors"
node --import tsx "$d/answer.mts" "$editors" dry contrast "$lookups"
node --import tsx "$d/answer.mts" "$editors" --manual-gpt-6-luna contrast "$lookups" "$guard"
node --import tsx "$d/answer.mts" "$editors" report contrast "$lookups" --anonymous > "$lookups/review.json"
node --import tsx "$d/answer.mts" "$editors" report contrast "$lookups" --disagreements "$a" "$b" > "$lookups/disputes.json"
node --import tsx "$d/answer.mts" "$editors" report contrast "$lookups" --reviewed "$a" "$b" "$third"
```

Use the two independent grade files and optional tie decision as above.
A reviewer checks all material premises against the full history and the
cited originals. A useful answer chooses the right option with its reason
or asks for the decisive missing fact when genuinely unresolved. Each
reviewer sees only one version of each story. In this view `e0` is
today and `e1` is the first earlier record.
