# WatchBench

Measure the interruptions a user would experience after installing natural-language watches.
The first suite follows a fictional theatre crew through a lighting upgrade. It has 25 requests,
including three frontier requests, a silence-only request and a cancellation counterfactual.
The expected firings live in [world.ts](world.ts), independently of the compiler and the DSL.
The [corpus](corpus.ts) contains only invented evidence.

## Run

Use the same Node and dependency setup as the repository. Run from the repository root.
The live modes perform real inference and may consume quota or incur charges. They are separate
from the automated test suite. The default compiler and judge use a signed-in Claude Code CLI
with model `claude-opus-5-5`. The CLI runs in a fresh directory with no agent tools. The
gateway retains its compiler lookups. The default embedder is the local
`Qwen/Qwen3-Embedding-0.6B` test server. Use `scripts/test-embedder.sh start` if needed,
or set `OMNESIS_TEST_EMBEDDER_URL` and `OMNESIS_TEST_EMBEDDER_MODEL` for another loopback server.

```sh
npm run eval:watch -- --list
npm run eval:watch -- --suite smoke --budget 8
npm run eval:watch -- --suite full --variants --budget 30
npm run eval:watch -- --tag temporal --samples 3 --paraphrases
npm run eval:watch -- --only shipment-delay
```

The smoke set exercises email, bank rows and individual chat replies. Each sample starts
with a blank gateway. A sample compiles all selected requests before any future evidence
arrives. Each counterfactual uses another gateway with the same history and the original
compiled definition. A missing definition fails the variant too. Paraphrases get independent
compilations. To compare two runs, pass `--compare PATH_TO_PREVIOUS_RUN`. The comparison
checks the dataset digest and matches cases by sample, timeline and ID.

| Mode             | Compiler                                    | Judge                                               |
| ---------------- | ------------------------------------------- | --------------------------------------------------- |
| `live` (default) | Live                                        | Live                                                |
| `compiler`       | Live                                        | Fixed affirmative decision without extracted fields |
| `judge`          | `--definitions RUN/1-base/definitions.json` | Live                                                |
| `replay`         | `--cassette RUN/answers.jsonl`              | Same cassette                                       |

Use `--mode` to choose a mode. Compiler mode can expose schema-dependent failures when a
judge must supply fields. Replay still runs real local embeddings. It never falls back to live
inference on a missing recording. Keep model names and sample order the same for replay.
Diagnostic modes are unsuitable for reporting live quality.

Use `--compiler` and `--judge` to choose models. For an OpenAI-compatible Chat Completions
service, set `WATCHBENCH_BASE_URL` (including the API prefix) and optionally
`WATCHBENCH_API_KEY`. Only HTTPS and loopback HTTP are accepted. The upstream must return
usage counts. Supply `--prices '{"input":6.25,"cached":0.5,"output":25}'` with the applicable
USD rates per million tokens for custom backends or models. The example rates are estimates.
The default budget of 25 USD applies across samples and variants. Admission reserves an
estimate before each request. Actual token counts can exceed estimates and the CLI may charge
against a subscription. Failed calls with unknown usage retain their reservation. Embedding
compute is local and excluded from the USD estimate.

## Read a run

Each run prints a fresh directory under `evals/watch/runs/`. Keep its contents local.
The configuration includes the Git revision, dirty flag, model choices and dataset digest.
The world, requests, compiled definitions, model exchanges, usage records, traces and
per-case evidence are available alongside the Markdown scorecard and JSON results.

- Exit 0 means every selected case passed.
- Exit 1 means the benchmark ran and at least one expectation failed, including refusals.
- Exit 2 indicates an infrastructure or inference problem. Inspect the call log and
  partial artifacts before drawing conclusions.

A pass requires an installed, operational watch and an exact one-to-one match of firings
with expectations. The scorer uses the virtual instant at which a firing first became visible.
Each expected instant is exact unless it grants a forward tolerance in milliseconds.
Evidence IDs refer to fixture documents. Subjects match structured values such as a transaction
or message ID. Unmatched firings count as false alarms. Refusals stay in the denominator.
A paused watch or parked judgment cannot earn a pass by staying quiet. Explicit one-shot
requests may retire after firing. Capability tags describe the intent of a request. Inspect
the actual definitions to see which nodes the compiler chose.

## Extend the benchmark

1. Add dated events to the corpus, with distinct source and arrival times for delayed sync.
   Use unique external IDs across sources, reusing the same ID for a new document revision.
   Batch simultaneous arrivals and provide the source's real analytics schema where available.
2. Write a request and its expected observations in the case list. Include hard negatives and
   evidence constraints. Avoid copying a known DAG or deriving expected answers from its output.
3. For a counterfactual, supply the complete alternate timeline with identical pre-install
   history, and the alternate expectations on each affected request.
4. Run the focused unit tests and the affected live cases. Keep generated runs outside Git.

The driver registers the synthetic roster, stops automatic sync, then submits normalized
documents and analytics rows over gateway HTTP. It exercises ingestion, indexing, the
Watch journal, the compiler's historical preflight, recall and judges. Provider authentication,
raw provider parsing, physical notification delivery and background item recompilation are
outside the measurement. A synthetic-only gateway clock advances through deadlines even with
no new arrivals. At the exact deadline an arriving cancellation gets a chance to win.
Model timeouts and index waits still use wall time. With the synthetic clock disabled,
the normal gateway scheduler owns these operations.
