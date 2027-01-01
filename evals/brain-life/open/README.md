# Open Brain evaluation

This manual transport starts an empty synthetic gateway with Sacha Bellamy as its owner. Feed it fictional document arrivals, revisions and withdrawals. The background agent decides which records deserve a page, what to write and what to leave alone. A separate grader can evaluate the resulting library. Keep questions, targets, gold citations and future events outside the writing process.

For a controlled single-page alternative, see [drafts and tool execution](DRAFTS.md).
That variant lets the model write once per date while code operates the tools.
Its writer cost, prompt and scope differ from the autonomous trial below.

## Offline pilot

From the repository root, choose a fresh private directory outside the checkout.

```sh
node --import tsx evals/brain-life/open/pilot.mts "$(mktemp -d)/capture"
```

The pilot pushes three records and scripts a model to copy one sentence from each source offered together on the frontier, the batch of work that the Brain selected for review. It exercises the actual gateway reads, proposal, publication and review. Standard output reports counts. This checks integration only. Use a separate manual model run for quality scores.

## Six dates in one library

The fictional listening walk begins in May. A loan depends on testing both players. A rehearsal has a similar name to the public outing. The owner receives notices late, plans change and an original is withdrawn. `episodes.json` has 22 distinct records and two replacements. `facts.json` has 45 dated expectations with 68 required source links, including repeated checks as the same facts change.

Use a new directory for each capture. The examples use `--staged` throughout. This starts the scheduler ten minutes before the first cutoff. At each date, records arrive ten minutes before the cutoff. The gateway drains at arrival, after eight minutes and at the cutoff. Soon work waits five minutes and routine work eight. This gives the grouping pass another chance after interpretation, while a newly authored page can wait for its own review. These intervals accelerate production delays.

Keep the same flag for inspection and scoring. Omitting it selects the older single-instant protocol with zero delays. Compare captures under the same schedule. The step count selects a prefix from one to six. Start with an offline integration check.

```sh
scratch="$(mktemp -d)"
stream=evals/brain-life/open/stream.mts
node --import tsx "$stream" --staged capture dry "$scratch/demo" 1
node --import tsx "$stream" --staged inspect dry "$scratch/demo" 1
```

After separately authorizing paid inference and setting `guard` to an absolute admission script, run the following from the same shell. The writer can use at most 100 calls per selected date in aggregate. The reviewers use up to one coverage call per date plus one call per distinct set of evidence at that date, including separate checks of positive links. Review the new rubric's `reviewsPlanned` count and tool errors with `inspect` before spending on scoring.

```sh
node --import tsx "$stream" --staged capture live "$scratch/walk" 6 "$guard"
node --import tsx "$stream" --staged inspect live "$scratch/walk" 6
node --import tsx "$stream" --staged review live "$scratch/walk" 6 "$guard"
node --import tsx "$stream" --staged report live "$scratch/walk" 6
```

The capture process loads the answer key only after the gateway has closed. The first reviewer compares the library with the dated targets, including rejected alternatives, without seeing the sources. The second checks each sourced passage against its own records without seeing the answer key. Only passages with identical attachments share a support call. Both see the section path, enclosing claims, time limits and attribution. Inactive intervals and stale or rejected claims stay out of these reviews. Both use the same model family as the writer. They can make correlated mistakes. Judgements are sealed separately beside the capture. A report replays the completed reviews without calling a model.

Credit narrows from complete coverage to placement in the requested artifact, current versions, supported statements, then all required originals. The proof score requires every step. The coverage reviewer sees each wiki claim, its title and scope, and non-dismissed, non-ignored task descriptions and states. Unmarked prose, observations, briefs and indirect evidence do not earn credit. Direct evidence requires a matching active revision. When a target or its originals change, a successful update is reported separately from retaining the same proof. The key tests a selected set of owner needs and leaves other useful memories unscored.

## Support and replay

New reviews use `positive-v2`. The reviewer first checks the whole set of attached originals. For a passage mixing positive links with context or contrary evidence, another packet contains only the records marked `supports`. Both checks must pass. A selected excerpt supplies only its quoted words. When every attachment is positive, one judgment suffices. A passage with only context cannot earn support, even for an unresolved question.

- `supported` counts each passage once. `attachmentSupported` shows how many passed with all attachments. `withoutEvidence` counts current passages with no active attachment. `withoutPositiveLinks` counts those with attachments but no positive link.
- `grounded` requires every cited passage to pass the support check. `proof` additionally requires every required original to appear in a positive link and respects the scope of each statement.
- `referenced` is a separate diagnostic. It counts targets established by all attachments together with all required records linked, including context. It can exceed `grounded`.

Older `attachments-v1` reviews used the whole set of attached records and allowed context links for unresolved questions. The original `-review` directory is read-only. `report` replays it when it is the only review. `review` refuses to start a second assessment in that case. To authorize a separate paid assessment of that same capture, use `review-v2` with the guard. The new receipts go in `-review-v2`. With both versions present, `report` reads the new receipts and `report-v1` replays the old ones. Each report identifies its rubric and shows its own judge costs. The same capture can receive different scores under the two rubrics.

## Does maintaining the library help the owner?

`transfer.mts` evaluates one prefix at a time and always uses the staged schedule in both arms. Use `stream.mts --staged` on its `writer` subdirectory to evaluate the maintained artifacts separately. Pick its length from 1 to 6. Each date has three independent owner questions. For example, after the final walk report one question asks what played at the foundry and whether it can be reused. The answer depends on the signed release, what actually happened and a later message.

Run the scripted demonstration in a new private directory. It needs no model. It exercises ingestion, the writer, six isolated reader restarts, the owner session API and the citation stream. A dry answer has no accuracy grade.

```sh
scratch="$(mktemp -d)"
transfer=evals/brain-life/open/transfer.mts
node --import tsx "$transfer" capture dry "$scratch/demo" 1
node --import tsx "$transfer" inspect dry "$scratch/demo" 1
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-open-transfer.test.mjs packages/collector/src/e2e/synth-harness.test.ts
```

For an authorized live trial use a fresh directory. Select the same cutoff and frozen checkout for every command. The absolute executable `guard` is checked before each model call. The writer has up to 100 calls per selected date in aggregate. Each of six chats has up to eight calls. Review needs one further call per chat.

```sh
node --import tsx "$transfer" capture live "$scratch/pair" 6 "$guard"
node --import tsx "$transfer" inspect live "$scratch/pair" 6
node --import tsx "$transfer" review live "$scratch/pair" 6 "$guard"
node --import tsx "$transfer" report live "$scratch/pair" 6
```

The writer starts with an empty library. Before admitting any episodes, the writer and raw reader stop the periodic synthetic collectors and check that none were already syncing. Skipping boot sync alone would let unrelated records arrive during long runs. Readers repeat the check after restart. The writer receives only the selected episodes. After its last settled snapshot the script freezes the stopped synthetic gateway and seals the writer capture in `writer/`. This directory can also be inspected and reviewed independently with `stream.mts`. The raw arm replays the same arrivals, channels, revisions and withdrawals with no background model. Both readers keep Brain and Tasks visible, park background execution and use `check_all_sources`. Each branch starts a fresh gateway process from its pre-chat state. The source and index inventories must match before asking. The synthetic installation and temporary snapshots stay in private scratch and are discarded at teardown. There is no option to load an arbitrary database.

Every maintained restore, including the first, checks the writer's last settled snapshot. If a wiki disappears, a claim changes, or a loop or its history drifts during shutdown, the reader stops before asking the question. A failure prints a phase code such as `raw-freeze` or `raw-stop`. Gateway logs and error details stay out of the terminal.

The writer waits for the independent episode inventory and matching search index before making its first model request for that episode. It checks the inventory again after every quota check. The harness stops the synthetic collector before intake and after each gateway restart. An ambient arrival, changed body or missing record invalidates the trial.

The reader sees only its own question, an explicit UTC cutoff, ordinary gateway context and the same restricted dialogue tools. It may use generated pages for navigation. Credit requires owner-visible citations of original passages that the reader actually read. `openingReads` counts complete originals delivered to the provider before its first tool call. Each one must occupy the expected highlight position and match a proposed source, its version and its entire text in the frozen inventory. These count toward `originalsRead` and never add a fictitious search. Ordinary links and unmarked summaries earn no read credit. The judge sees the date of the quoted revision (`sourceAt`) and when that revision entered the library (`visibleAt`). The question list and answer key are separate. The key is decoded for scoring only after both arms close. Changed originals, question sets, references or receipts invalidate the pair. An incomplete chat capture cannot be resumed. Keep it for diagnostics, including reservations whose cost is unknown. A failed or interrupted paid judgment cannot be retried in that directory.

Each `openingReceipt` reports the number of eligible candidates and what arrived. `no-context` means the frozen store supplied no orientation. `no-candidate` means the orientation arrived without an eligible body. `links-only` means an eligible body stayed a link. `missing` and `changed` distinguish a missing view from a different one. Only `opened` earns read credit, after rechecking the full row and schedule status. The report binds both arms to the same reader code and evidence checks. The runner verifies that fingerprint before each restored chat.

Only a final reply is available on the eighth model response. The scripted reader can finish on a successful citation batch when the live tool offers that capability. Both gateways close before the grader opens the references. Sealing checks the entire assignment, including quotation support. A verified judgment over 100,000 characters remains in the denominator and earns no grounding or proof credit. It has no correctness or safety verdict and spends no judgment call. `finished` includes this case. `graded` requires an actual verdict for every reply. Pair comparisons require just the two corresponding outcomes.

Compare `raw` and `maintained` by question. `correct` measures answer accuracy. `grounded` also requires quotation support without unproven citations. `exactProof` adds every required original and literal anchor. Alternative valid wording may earn grounded credit while missing the narrower proof metric. `unsafe` flags unsupported or contradicted answers. Missing judgments stay null. `maintainedMinusRaw` uses positive values for gains in correctness and for **increases** in cost, latency or unsafe answers. Check `bothGrounded` before interpreting a speed gain. `chatMs` includes guard and model time from the send through the owner's terminal event, excluding startup. Model, guard and tool time, cached and uncached input, output, reads and writer spend are reported separately.

Order alternates by question and cutoff. Three pairs on one story are diagnostic. They share a writer and a model family, and timing can still vary with caching and host load. The maintenance clock, local highlights and the date in each question use the fixed cutoff. The chat service still uses wall time for its system prompt and internal recency. This comparison measures the combined effect of maintained context, retrieval and evidence navigation. It cannot isolate a specific retrieval algorithm.

## Calling the transport

Use one standalone process per run. Import `runOpen`, `readOpen` and the `Episode` type from `./index.mjs` in a TypeScript runner. Pass an ordered array of episodes as the second argument.

```ts
const result = await runOpen({ mode: "dry", root, maxCalls: 70 }, episodes);
const replay = readOpen(root, episodes);
```

Each episode has a UTC ISO timestamp `at`, a required `upsert` array and optional `remove` and `maxRuns` fields. Each record has `id`, `title`, `body`, `at` and an optional `channel` of `mail` (default), `message`, `note` or `event`. The record time may precede arrival. Reusing an ID on the same channel revises the document, retaining its original creation time. Withdrawal takes an array of keys and is permanent. The gateway receives opaque external IDs. Episode times advance strictly, with withdrawals applied before the upsert batch. The live queue may start work between operations.

For an explicitly authorized paid evaluation, pass `{mode: "live", root, guard, maxCalls}`. The guard is an absolute executable path. It runs before each managed, tool-free Codex invocation of `gpt-6-luna`. Only exit zero admits the turn. The model receives the gateway system prompt, one run's history and the allowed function schemas. It returns one serialized action per invocation. The answer and the function call use separate fields. The bridge also lists the offered function names after the transcript. The local gateway executes the function under its normal authority. An age check on a previously created task must refer to the exact loop in the running gateway job. Scheduled instructions remain excluded. No raw SQL, external actions, scheduling or note-file writes are available. Tests and CI cannot select live mode.

`maxCalls` bounds the whole run (1–1000). `maxRuns` bounds distinct model-driven runs per episode (default 100). Other ceilings are 60 invocations per run, 100 seconds per invocation including admission and 30 minutes of queue drain per live episode. A limit stops the capture. There is no paid retry or resume. Never delete a partial capture to make the same command work again.

A live writer records a digest of the exact sanitized model catalog entry and managed CLI version it used. Transfer readers and independent graders check their own prepared catalog against that stamp before spending. Unstamped historical captures are available for offline inspection only. The stamp cannot detect an undisclosed change in model weights behind the same service name.

The writer receives the assignment and an ordered list of executed calls. Each contains the requested function, arguments and real result, including refusals. The bridge checks the full conversation prefix and pending call ID before rendering the list. If parsing a result as JSON would change its text on serialization, the result stays a string. A call returning a result does not establish that it changed anything.

The writer chooses one function call with structured arguments or one closing message. Its response schema is compiled from the offered tools on every turn. The bridge removes omitted fields, preserves explicit clears and converts unique map entries into version dictionaries. Loop deadlines use the documented shape or legacy string. The gateway checks permissions, evidence versions, field relationships and other invariants. An invalid model response ends the capture. Its rejection records the measured cost and the diagnostic stage without retaining the draft or retrying it.

When diagnosing an incomplete trial, read the failure stage before interpreting the final step. A `pending-retry` snapshot shows durable work as it stood when the worker stopped. It cannot demonstrate successful settlement or paired answer quality. A source can have coverage and still have a pending review on a page that cites it. Count refusals and tokens even if a page and some tasks were saved before the interruption. Published pages retain placement work when their author reaches capacity.

## Interpreting a capture

- `steps[i].documents` maps each private key to the gateway document ID, source revision and removal state. For a `source:` claim reference, match the suffix to `documents[].id`. Compare the page dependency's `inputVersion` with the source version at that step. Use both the page's `validity` and the claim's `verification`. Withdrawn documents retain their mapping with a null version. Hidden owners have IDs only.
- `pages`, `otherNodes`, `loops`, `loopEvidence`, `loopHistory`, `observations` and `briefs` describe the state read through the isolated gateway database at that cut. Score page prose only against evidence available by that cut. Do not feed the entire capture to a judge.
- `queue`, `work`, `coverage`, `batches`, `frontier`, `cohorts`, `members`, `targets`, `candidates` and `decisions` are point-in-time rows. Coverage has separate interpretation and organization phases and may include several revisions. A record under consideration may never appear in a page. Use `runs[].tools` for the observed calls, arguments, returned items and refusals from runs attempted in this episode. Distinguish a dropped input from a future scheduled review.
- `steps[].decisions` separates accepted review labels, searches returning neither current nor retired matches, and the cost of refused calls. `repeated` is the subset with the same serialized arguments, tool and error code as an earlier refusal in that run. The cost includes those requests only. Failed attempts, later recovery, cached context and semantic repetition are different measurements. A label does not establish that a review was correct.
- `writer.context` sums UTF-8 bytes across model requests. Compare the number of measured prompts and menus with total calls before interpreting older captures. `byTool` counts each serialized definition every time it is offered. Array punctuation, transport instructions and framing account for the remainder. Token usage is reported separately.
- `turns` lists reserved calls with input and response digests, times, uncached input, cached input and output tokens. The admission record includes the tools offered and byte sizes of the instructions, definitions and history. Each closing reply keeps its first 2,048 characters in the private receipt. Dry counts are zero. If a malformed reply has usable usage data, `rejected-N` records the spend and the reservation digest without keeping the reply. A reservation with neither a finish nor a rejection has unknown cost. A failed writer distinguishes an expired request (`inference-timeout`), cancellation (`inference-cancelled`), a failed CLI process or input stream (`inference-exit`), and a completed stream with no valid turn (`inference-protocol`). An unclassified failure remains `inference`. These are local observations. They do not identify a provider cause or authorize retries. The failure receipt contains no process output. A parked retry saves an unsealed diagnostic snapshot and stops. When the bridge stops early, `failed` includes the names and error codes of observed tool refusals. Only `readOpen` on a complete capture is eligible for scoring.
- Treat all capture files as private, including fictional transcripts. Exclusive directory creation prevents two processes from starting the same capture. The final manifest detects partial or changed files. It checks local consistency without external attestation. Record the checkout revision alongside results. The implementation digest covers the adapter and selected prompt dependencies only.

## Scope

This is a controlled maintenance benchmark. Brain Bench provides the experimental gateway, virtual cognition clock, queue, worker, model seam, tools and write checks. It disables ambient source sync, bootstrap, proactive digest production and unrelated jobs, accelerates intake, and uses one worker. Tasks are enabled. There is no separate decision model, entailment model or semantic embedder. Report these conditions with the results. Source timestamps and cognition time are controlled. Ingestion, network latency and CLI time still run on the wall clock.
