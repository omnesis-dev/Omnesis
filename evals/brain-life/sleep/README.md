# Rehearsing future questions

This study asks whether it is worth doing extra work before the owner has a question. The writer gets only arrivals already visible on a [fictional timeline](../sleep-world/). A later reader must choose between four options or say the records leave the choice open. One earlier fact changes between two versions of each history.

## How it works

1. [Prepare the history](chronicle.mts) as successive batches. The writer cannot see the question, future arrivals, grades or other versions of this history.
2. [Write a cue](author.mts) suggesting when an original might help and a contrast suggesting when it might mislead. Require direct textual support. A changed batch can invalidate a hint. Writer failures keep their place in the totals.
3. [Rank current originals](rank.mts). Compare keyword and vector retrieval with the same search using the cues. Both may choose four earlier records by default. A third arm supplies all current originals. Every reader sees the final arrivals.
4. [Read the originals](reader.mts) without any generated hints, ranks or labels. An identical request reuses one frozen response. A changed ordering or different wording is a different request.
5. [Measure](score.mts) whether the reader received all necessary passages, made the correct decision and quoted the relevant originals exactly. Report answers that passed both versions of a history. A choice when the evidence was inconclusive is a separate error.

The experiment adapts [sleep-time computation](https://arxiv.org/abs/2504.13171), [Auto-Dreamer](https://arxiv.org/abs/2605.20616) and [Hatchery’s information-scent argument](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory). Our synthetic timelines, limits and scoring rules are local to this study. The [consolidation extension](../consolidation/) tests whether the writer can also connect two episodes. The [associative experiment](../associative/) combines each record and its cues in a compact vector and follows links between originals.

## Deterministic checks

From the repository root, run the six suites with scripted responses. A dry writer plan is also available without an encoder or chat model. Give each experiment a new private directory outside any checkout. Use a canonical absolute path with an existing parent. Store only fictional material here.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-{packet-study,sleep-study,sleep-world,decision-read,decision-table,consolidation-study}.test.mjs

work=$(mktemp -d)
NIGHTS="$work/nights"
VECTORS="$work/vectors"
BASE="$work/answers"
study=evals/brain-life/sleep-run.mts
node --import tsx "$study" write dry dev "$NIGHTS"
```

## Manual, metered comparison

Only `live` tasks call the configured Codex reader or writer. These runs cost tokens. Use a pinned checkout, the supported Node release and an isolated test embedder from [the search guide](../../search/README.md). Set `OMNESIS_TEST_EMBEDDER_PORT` to that local test port. The encode stage only sends fictional inputs to loopback. Set `GUARD` to an absolute path to a trusted executable that exits zero while a model call is allowed. The guard is checked on every request. Use a private copy with stable contents and permissions. Do not launch paid stages in tests or CI.

After a fresh dry plan, invoke each live command deliberately. The last number limits new requests for that invocation. Repeat on the same directory until the stage has no pending work. A reservation consumes an attempt even if the process stops before completion. Review failures and unmetered requests alongside the score. Keep the model, guard, records, cache and source code fixed. A command refusing changed inputs means that run cannot be combined with the new version.

```sh
node --import tsx "$study" write live dev "$NIGHTS" "$GUARD" 8
node --import tsx "$study" write report dev "$NIGHTS"

node --import tsx "$study" encode report dev "$NIGHTS" "$VECTORS"
node --import tsx "$study" rank report dev "$NIGHTS" "$VECTORS"

node --import tsx "$study" answer dry dev "$NIGHTS" "$VECTORS" "$BASE"
node --import tsx "$study" answer live dev "$NIGHTS" "$VECTORS" "$BASE" "$GUARD" 8
node --import tsx "$study" answer report dev "$NIGHTS" "$VECTORS" "$BASE"
```

The [decision readers](../decision-read.mts) vary only the format of the final decision. `cite` collects quotations first. `matrix` evaluates each option. `elim` requires a decisive witness to eliminate an alternative. The separate [table experiment](../decision-table.mts) references numbered original sentences and checks the proposed conditions in code. The design draws on [TREK](https://arxiv.org/abs/2607.26977), [Thinking with Tables](https://arxiv.org/abs/2603.24004) and [ResearchQA](https://arxiv.org/abs/2607.11074). A structural check cannot prove a requirement was interpreted correctly.

Run one reader at a time against the completed control. Use a fresh path for each format and group. `all` uses the full current archive. `short` uses the two four-record policies.

```sh
reader=evals/brain-life/decision-read.mts
form=matrix
group=all
out="$work/$form-$group"
node --import tsx "$reader" "$form" "$group" "$NIGHTS" "$VECTORS" "$BASE" dry dev "$out"
node --import tsx "$reader" "$form" "$group" "$NIGHTS" "$VECTORS" "$BASE" live dev "$out" "$GUARD" 8
node --import tsx "$reader" "$form" "$group" "$NIGHTS" "$VECTORS" "$BASE" report dev "$out"
```

For the table use `reader=evals/brain-life/decision-table.mts` and `form=table`. With the same reader, `form=attributes` instead asks for an owner requirement and each alternative's observed value in a common unit. The host compares exact decimals and label sets. The report counts how many predicted conditions individually rule out an otherwise viable alternative. Correct arithmetic still requires the right rule, scope, units and sources. See [SCHEDBench](https://arxiv.org/abs/2608.00991) and [SymbolLKG](https://arxiv.org/abs/2608.26836). Use a separate output directory for every form.

For a prespecified untouched split, change `dev` to `holdout` throughout and omit the development-only rank step. Freeze procedures before reading outcomes. Published examples cannot establish independence for future tuning.

## Development observations

On 32 decisions the keyword and vector control found every necessary record once. Including the cues raised that to ten. This was still far short of the full archive. Here is what the reader did with the supplied records.

| Input or reader               | Correct | Complete support | Correct with exact proof | Both versions, of 16 | Guessed, of 8 |
| ----------------------------- | ------: | ---------------: | -----------------------: | -------------------: | ------------: |
| Search for four older records |       8 |                1 |                        1 |                    0 |             0 |
| Search with cues for four     |      10 |                9 |                        4 |                    1 |             0 |
| All originals                 |      11 |               20 |                        7 |                    1 |             1 |
| All, quote first              |      13 |               15 |                        8 |                    2 |             4 |
| All, check every option       |      21 |               21 |                       16 |                    4 |             3 |
| All, prove each elimination   |      17 |               18 |                       10 |                    1 |             0 |
| All, table of conditions      |      19 |               22 |                       13 |                    3 |             2 |

These are related development comparisons with the same frozen inputs. Counting support separately reveals decisions made incorrectly even after retrieving and quoting the necessary evidence. The first three rows took 79 writer calls and 78 distinct reader calls, using 2,051,176 input tokens including 877,568 cached, and 22,509 output tokens. Each alternative format added 32 attempts. One quote-first attempt failed without usage data and earned no credit. The option checklist improved complete answers but also increased guesses. None of the four decision formats is enabled for ordinary chat.
