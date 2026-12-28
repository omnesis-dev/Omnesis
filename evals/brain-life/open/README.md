# Open Brain evaluation

This manual transport starts an empty synthetic gateway with Sacha Bellamy as its owner. Feed it fictional document arrivals, revisions and withdrawals. The background agent decides which records deserve a page, what to write and what to leave alone. A separate grader can evaluate the resulting library. Keep questions, targets, gold citations and future events outside the writing process.

## Offline pilot

From the repository root, choose a fresh private directory outside the checkout.

```sh
node --import tsx evals/brain-life/open/pilot.mts "$(mktemp -d)/capture"
```

The pilot pushes three records and scripts a model to copy one sentence from each source offered together on the frontier, the batch of work that the Brain selected for review. It exercises the actual gateway reads, proposal, publication and review. Standard output reports counts. This checks integration only. Use a separate manual model run for quality scores.

## Six dates in one library

The fictional listening walk begins in May. A loan depends on testing both players. A rehearsal has a similar name to the public outing. The owner receives notices late, plans change and an original is withdrawn. `episodes.json` has 22 distinct records and two replacements. `facts.json` has 45 dated expectations with 68 required source links, including repeated checks as the same facts change.

Use a new directory for each capture. The step count selects a prefix from one to six. Start with an offline integration check.

```sh
scratch="$(mktemp -d)"
stream=evals/brain-life/open/stream.mts
node --import tsx "$stream" capture dry "$scratch/demo" 1
node --import tsx "$stream" inspect dry "$scratch/demo" 1
```

After separately authorizing paid inference and setting `guard` to an absolute admission script, run the following from the same shell. The writer can use at most 100 calls per selected date in aggregate. The reviewers use up to one coverage call per date plus one call per distinct set of evidence at that date, including separate checks of positive links. Review the new rubric's `reviewsPlanned` count and tool errors with `inspect` before spending on scoring.

```sh
node --import tsx "$stream" capture live "$scratch/walk" 6 "$guard"
node --import tsx "$stream" inspect live "$scratch/walk" 6
node --import tsx "$stream" review live "$scratch/walk" 6 "$guard"
node --import tsx "$stream" report live "$scratch/walk" 6
```

The capture process loads the answer key only after the gateway has closed. The first reviewer compares the library with the dated targets, including rejected alternatives, without seeing the sources. The second checks each sourced passage against its own records without seeing the answer key. Only passages with identical attachments share a support call. Both see the section path, enclosing claims, time limits and attribution. Inactive intervals and stale or rejected claims stay out of these reviews. Both use the same model family as the writer. They can make correlated mistakes. Judgements are sealed separately beside the capture. A report replays the completed reviews without calling a model.

Credit narrows from complete coverage to placement in the requested artifact, current versions, supported statements, then all required originals. The proof score requires every step. The coverage reviewer sees each wiki claim, its title and scope, and non-dismissed, non-ignored task descriptions and states. Unmarked prose, observations, briefs and indirect evidence do not earn credit. Direct evidence requires a matching active revision. When a target or its originals change, a successful update is reported separately from retaining the same proof. The key tests a selected set of owner needs and leaves other useful memories unscored.

## Support and replay

New reviews use `positive-v2`. The reviewer first checks the whole set of attached originals. For a passage mixing positive links with context or contrary evidence, another packet contains only the records marked `supports`. Both checks must pass. A selected excerpt supplies only its quoted words. When every attachment is positive, one judgment suffices. A passage with only context cannot earn support, even for an unresolved question.

- `supported` counts each passage once. `attachmentSupported` shows how many passed with all attachments. `withoutEvidence` counts current passages with no active attachment. `withoutPositiveLinks` counts those with attachments but no positive link.
- `grounded` requires every cited passage to pass the support check. `proof` additionally requires every required original to appear in a positive link and respects the scope of each statement.
- `referenced` is a separate diagnostic. It counts targets established by all attachments together with all required records linked, including context. It can exceed `grounded`.

Older `attachments-v1` reviews used the whole set of attached records and allowed context links for unresolved questions. The original `-review` directory is read-only. `report` replays it when it is the only review. `review` refuses to start a second assessment in that case. To authorize a separate paid assessment of that same capture, use `review-v2` with the guard. The new receipts go in `-review-v2`. With both versions present, `report` reads the new receipts and `report-v1` replays the old ones. Each report identifies its rubric and shows its own judge costs. The same capture can receive different scores under the two rubrics.

## Calling the transport

Use one standalone process per run. Import `runOpen`, `readOpen` and the `Episode` type from `./index.mjs` in a TypeScript runner. Pass an ordered array of episodes as the second argument.

```ts
const result = await runOpen({ mode: "dry", root, maxCalls: 70 }, episodes);
const replay = readOpen(root, episodes);
```

Each episode has a UTC ISO timestamp `at`, a required `upsert` array and optional `remove` and `maxRuns` fields. Each record has `id`, `title`, `body`, `at` and an optional `channel` of `mail` (default), `message`, `note` or `event`. The record time may precede arrival. Reusing an ID on the same channel revises the document, retaining its original creation time. Withdrawal takes an array of keys and is permanent. The gateway receives opaque external IDs. Episode times advance strictly, with withdrawals applied before the upsert batch. The live queue may start work between operations.

For an explicitly authorized paid evaluation, pass `{mode: "live", root, guard, maxCalls}`. The guard is an absolute executable path. It runs before each managed, tool-free Codex invocation of `gpt-6-luna`. Only exit zero admits the turn. The model receives the gateway system prompt, one run's history and the allowed function schemas. It returns one serialized action per invocation. The answer and the function call use separate fields. The bridge also lists the offered function names after the transcript. The local gateway executes the function under its normal authority. An age check on a previously created task must refer to the exact loop in the running gateway job. Scheduled instructions remain excluded. No raw SQL, external actions, scheduling or note-file writes are available. Tests and CI cannot select live mode.

`maxCalls` bounds the whole run (1–1000). `maxRuns` bounds distinct model-driven runs per episode (default 100). Other ceilings are 60 invocations per run, 100 seconds per invocation including admission and 30 minutes of queue drain per live episode. A limit stops the capture. There is no paid retry or resume. Never delete a partial capture to make the same command work again.

## Interpreting a capture

- `steps[i].documents` maps each private key to the gateway document ID, source revision and removal state. For a `source:` claim reference, match the suffix to `documents[].id`. Compare the page dependency's `inputVersion` with the source version at that step. Use both the page's `validity` and the claim's `verification`. Withdrawn documents retain their mapping with a null version. Hidden owners have IDs only.
- `pages`, `otherNodes`, `loops`, `loopEvidence`, `loopHistory`, `observations` and `briefs` describe the state read through the isolated gateway database at that cut. Score page prose only against evidence available by that cut. Do not feed the entire capture to a judge.
- `queue`, `work`, `coverage`, `batches`, `frontier`, `cohorts`, `members`, `targets`, `candidates` and `decisions` are point-in-time rows. Coverage has separate interpretation and organization phases and may include several revisions. A record under consideration may never appear in a page. Use `runs[].tools` for the observed calls, arguments, returned items and refusals from runs attempted in this episode. Distinguish a dropped input from a future scheduled review.
- `turns` lists reserved calls with input and response digests, times, uncached input, cached input and output tokens. The admission record includes the tools offered and byte sizes of the instructions, definitions and history. Each closing reply keeps its first 2,048 characters in the private receipt. Dry counts are zero. If a malformed reply has usable usage data, `rejected-N` records the spend and the reservation digest without keeping the reply. A reservation with neither a finish nor a rejection has unknown cost. A parked retry saves an unsealed diagnostic snapshot and stops. When the bridge stops early, `failed` includes the names and error codes of observed tool refusals. Only `readOpen` on a complete capture is eligible for scoring.
- Treat all capture files as private, including fictional transcripts. Exclusive directory creation prevents two processes from starting the same capture. The final manifest detects partial or changed files. It checks local consistency without external attestation. Record the checkout revision alongside results. The implementation digest covers the adapter and selected prompt dependencies only.

## Scope

This is a controlled maintenance benchmark. Brain Bench provides the experimental gateway, virtual cognition clock, queue, worker, model seam, tools and write checks. It disables ambient source sync, bootstrap, proactive digest production and unrelated jobs, accelerates intake, and uses one worker. Tasks are enabled. There is no separate decision model, entailment model or semantic embedder. Report these conditions with the results. Source timestamps and cognition time are controlled. Ingestion, network latency and CLI time still run on the wall clock.
