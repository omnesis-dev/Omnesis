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
