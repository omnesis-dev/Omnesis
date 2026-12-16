# WatchBench

Measure the interruptions a user would experience after installing natural-language watches.
The first suite follows a fictional theatre crew through a lighting upgrade. It has 25 requests,
including three frontier requests, a silence-only request and a cancellation counterfactual.
The expected firings live in [world.ts](world.ts), independently of the compiler and the DSL.
The [corpus](corpus.ts) contains only invented evidence.

## Hard and Frontier

Hard has 30 requests and Frontier has 15. Together they form the `challenge` suite.
The owner buys equipment, volunteers at a book fair and plans studio work.
The [money](money.ts), [people](social.ts) and [planning](plans.ts) stories define a
private ledger of facts, alternative futures and reasons for the expected outcomes.
The [renderer](render.ts) sends only normalized evidence with opaque identifiers.
Dates are in 2027 UTC. Install on July 1 and observe through September 30 at 23:59.
Each story has one decision per future. A watch that retires after that decision can pass.
An early, late, duplicate or unrelated alert fails the timeline.

Every request has a paraphrase and six futures, except the kiln refund with eight.
The 272 scenarios include 131 expected alerts and 141 silences. For example, the kiln
refund can post in full a minute before the deadline, post late, arrive only in part,
come from the wrong merchant, or be promised again without ever landing. An agreed
extension changes the deadline. The ledger records the credited amount at the deadline.
Each path reuses the same compiled definition and starts from identical history.
A compiler refusal fails every path, even if the expected outcome is silence.

```sh
npm run eval:watch -- --suite hard --list
npm run eval:watch -- --suite challenge --density scale --generate
npm run eval:watch -- --suite hard --only clay-refund
npm run eval:watch -- --suite frontier --batch-size 3 --base-only
```

The new suites include variants by default. Use `--base-only` for exploration.
`--batch-size N` groups consecutive selected stories in one gateway. By default all
selected stories coexist. Smaller groups reduce unrelated judge calls. Changing the
grouping, selection or density changes the corpus and its digest. The primary score
counts requests correct across **all** futures. Base-only runs omit this score.
Reports split the two difficulty levels, record installation, check time and required
evidence together, and count correct-time candidates with wrong evidence and vice versa.
Timers and bank events without document IDs are scored on timing and count. With
`--paraphrases`, agreement includes pairs that both fail. Check the separate count of
pairs where both pass.

### Background activity

- `focused` (default) uses the authored stories with their own near misses.
- `daily` adds 273 days of community activities from January through September.
- `scale` uses the same nine months with 25,000 WhatsApp messages, 8,000 emails,
  1,500 transactions, 600 events, 1,000 files, 15,000 browser visits, 90 activity
  reports and 400 contacts. Messages and browser visits arrive in daily documents.
  Health and browser records are text summaries. Bank rows use the normalized Plaid schema.
  The background is deterministic and templated. Use it to measure sensitivity to noise.

Generate without inference using `--generate`. The run directory includes `ledger.json`
with private answer rationales and source facts, `world.json` with the rendered stories,
and `config.json` with the replay groups. A shared `background.json` is written once
when selected. Every group sees the same background. The simulated arrival time of
each daily background batch is 23:55 UTC. Use the group manifest and source IDs to
interpret results. Larger runs can require substantial local indexing time and model quota.

### Compiler retrieval

By default WatchBench also assigns the interactive agent role to its isolated
compiler backend. This starts the service that provides the compiler with the
gateway's read-only tools. A compiler turn missing `search_many` invalidates
the run. The report counts turns offered tools and tool calls requested.
Inspect `calls.json` for names and `answers.jsonl` for returned evidence.
A request alone does not establish a successful lookup.

Use `--no-compiler-tools` to reproduce the original setup, including when
replaying recordings made before this change. Live recovery requires a matching
tool configuration in the manifest. Tool replay ignores known execution timings, local fetch update times
and the matching index timestamps of a completed scan. Differences in evidence
or ranking still cause a cassette miss.

### Using GPT via Codex

Sign in to Codex and refresh the local model list first. The pinned CLI needs
the requested models in `$CODEX_HOME/models_cache.json` (default home `~/.codex`).
WatchBench strips native tools from a temporary copy of their catalog entries. Set both model
names to the desired GPT model. Without `WATCHBENCH_BASE_URL`, names starting with
`gpt-` run through ephemeral Codex CLI turns with low reasoning effort, read-only
sandboxing, user configuration ignored and native tools disabled. The CLI receives
the gateway instructions and messages on stdin. Gateway lookups follow the same
protocol as the Claude adapter. Use only synthetic data. CLI usage includes CLI
prompt overhead. Supply explicit accounting rates. This example uses the same
token weights as the original benchmark for comparison, **not provider pricing**.

```sh
npm run eval:watch -- --suite hard --only lunch-drift \
  --compiler gpt-6.1-terra --judge gpt-6.1-terra \
  --prices '{"input":6.25,"cached":0.5,"output":25}' --budget 10
```

Use the same model names, grouping, filters and variant options with
`--mode replay --cassette RUN/answers.jsonl --compare RUN`. Reported usage is
token-equivalent. Failed calls can consume their reserved estimate.

To recover a live run after an interruption, repeat its command with `--reuse RUN`.
The runner checks the corpus, grouping, model names, adapter version, HTTP endpoint digest, variants, samples and selected
requests. Older manifests without a profile cannot resume live. It starts a fresh gateway, consumes previously recorded answers once per
matching request, then **uses live inference for any misses**. The new cassette
contains both kinds of responses. Cost in the new report covers new calls only.
Use replay mode for a strict offline run.

When a compiled definition names a gateway person ID, frozen definitions can carry
a `watchbenchPeople` mapping. The runner resolves a stored synthetic email in each
fresh gateway and removes this metadata before installation. It never matches a
person by display name. People without email aliases lack this portability.
Each replay assigns new database IDs. WatchBench carries document references in frozen
plans via a `watchbenchDocuments` mapping across timelines using the installation history’s unique external IDs. This
includes references inside investigation instructions. Regenerate older frozen
plans that reference document IDs before comparing alternate timelines.

Long idle intervals advance at most one simulated day per HTTP request so a
series of timer judgments can complete without one long-running request.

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
Model timeouts and index waits still use wall time. A replay step can spend up to
30 minutes draining due work, including sequential judge retries. Individual model
deadlines still apply. With the synthetic clock disabled,
the normal gateway scheduler owns these operations.
