<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# The Brain Bench

The end-to-end correctness net for the Brain (the "brain").

A bench test boots a **real gateway** with the whole cognition engine live — durable intake,
queue, rhythm enqueuers, drainer, run driver, tool layer, write gates, cascades — drives
deterministic stimuli, and asserts on what the brain left behind through the same admin
surface the portal and CLI read. The only substitution is the model, wired at the
production seam (the `background-agent` inference assignment).

## What the bench is for, and what it is not for

It answers **"given a decision the Brain made, did the machine do the right thing?"**
It never asks "was that a good decision". Quality belongs to the scorecard / eval lane,
which is deliberately separate — so improving a prompt can never redden correctness CI.

Concretely: assert that an `observation_note` call produced an observation row with its
claims, citations, related loops and note-time scores wired up, and that the morning run
shipped it into the Morning brief conversation. Do not assert that the Brain _should_
have noted that document.

## Anatomy of a test

```ts
import "./synth-env.js";
import {
  BrainBench,
  call,
  ref,
  compressCognitionCadences,
  email,
  sourceInterpretations,
  preserveCurrentOwner,
} from "./brain-bench/index.js";

compressCognitionCadences(); // module scope — the spawned gateway inherits these

const DOC = email({ externalId: "x-1", title: "Deposit request", content: "…" });

let bench: BrainBench;
beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    brain: { knowledge: { soonDelay: "1s", routineDelay: "1s" } },
    behaviors: {
      dynamic: sourceInterpretations({
        // Preserve current legacy context only; repairs need explicit decisions.
        maintainNode: preserveCurrentOwner,
        sources: [
          {
            docTitle: DOC.title,
            plan: (ctx) => ({
              calls: [
                call("open_loop_search", { query: "deposit" }),
                call("open_loop_create", {
                  title: "Send the deposit",
                  confidence: 0.9,
                  importance: 0.8,
                  docs: [ctx.subject],
                }),
                call("open_loop_ledger_append", {
                  id: ref("open_loop_create", "loop.id"),
                  note: "Tracked.",
                }),
              ],
            }),
          },
        ],
      }),
    },
  });
}, 300_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

test("…", async () => {
  const [docId] = await bench.pushAndSettle([DOC]);
  const loops = await bench.obs.loops();
  expect(loops.items).toHaveLength(1);
});
```

### Evidence-backed maintenance

Source ingestion is processed by `synthesis.knowledge` batches. New source
interpretation tests use `behaviors.dynamic: sourceInterpretations({ sources,
maintainNode })`. Each source decision matches the actual frontier document ID
and/or title. Its context retains the real synthesis run ID, kind and flavour;
`ctx.subject` is the offered source document ID. The helper executes real tools,
then completes exactly the offered input fingerprint. It never aliases a synthesis
batch into a per-document datum run. Matching decisions fetch the complete source
through `fetch_many`. Temporal casualties arrive with the frontier; the helper
reads further pages through `knowledge_temporal_context` before discovery can settle.
Use `contentContains` to select distinct decisions for actual source revisions.
Negative gate scenarios specify `expectedRefusals: [{ tool, code }]` on the exact
source decision. The puppet accepts exactly those declared canonical-tool refusals as
expected scenario outcomes; unexpected errors preserve unfinished work. Rejected `knowledge_save`,
`knowledge_edit`, `knowledge_retire` or `knowledge_discovery_complete` calls never count
as successful settlement. Opt-in `maxRevisionConflictRetries` allows bounded frontier
reacquisition after revision conflicts or when publication rearms organization review
between an all-covered source offer and its completion. Already covered source
interpretation is not replayed, and recovery does not override declared negative-path
refusals.
Other unexpected refusals end the turn with work unfinished. A successful
`knowledge_edit` settles its node exactly as `knowledge_save` does, and a successful
`knowledge_retire` of the offered page settles it too (the retired page leaves the frontier).

`maintainNode` is an explicit scripted repair policy for existing owners/pages. It
must call `knowledge_save` (or `knowledge_edit`) with the offered fingerprint, current revision and
input versions. `preserveCurrentOwner` preserves only current legacy context claims and an empty
overview. It keeps context relations unverified and refuses stale or custom owner
prose; those need a scenario-specific repair. A source deletion never deletes an
owner: it queues the owner's node, stale, for review. `keepReviewedOwner` is the
review's keep decision, saving such an owner as it stands; a scenario applies it
to the owners it means to keep, and any other decision (an `open_loop_update`,
an `annotation_retract`, an `observation_withdraw`) is scripted like any other. Omitting node maintenance deliberately
leaves it unfinished;
a source creation plan cannot stand in for repairing an existing owner. Source
revisions may be offered repeatedly, so decisions must inspect the offered content
or use real owner lookup tools before choosing creation versus update. A functional
source plan receives `(ctx, item, steps)`; inspect those real tool results to
reconcile existing owners when the same source is offered again.

Use `obs.runsForSource(documentId)` to find actual runs with a successful
`knowledge_discovery_complete` call. A batch can process several sources, and a
source can participate in several batches. That includes the organization cohort
that a later organization pass forms from freshly interpreted sources, so a test that
counts how often a source was interpreted uses `obs.interpretationsForSource`
instead. `obs.runForDoc` remains restricted to
legacy datum runs. Assertions on datum dedupe keys, datum spend, created/updated
flavours and prompt diffs need explicit migration to maintenance outcomes, coverage,
input versions and canonical owner state.

The anatomy example preserves this scenario's existing grounded owner text.
Repair scenarios must supply their own factual update policy. For further source
ingestion examples see `brain-smoke.e2e.test.ts`. To exercise short delay tiers with wall-clock tests,
set the production `brain.knowledge.soonDelay` and `routineDelay` knobs explicitly;
virtual-clock tests should advance the clock to their actual due times.

`seedHistory` creates an explicit persisted corpus fixture for historical-admission
regressions. Its transaction inserts real evidence and removes only that fixture's
arrival journal, representing a corpus that predates incremental intake. It leaves
coverage absent: operator consent, daily and lifetime admission bounds, model reads,
and revision coverage still run through the real engine. Live-arrival cases use
`push` or `pushAndSettle`. Historical counters count source-revision work items;
they cannot imply corpus completion or assign shared batch tokens to individual sources.

A scenario about context growth scripts the input size each request reports:
`startOpenAiServer({ respond, promptTokens })` serves the puppet behind a custom
`extraInference` backend and answers every request with `promptTokens(messages)`
as its `prompt_tokens` (the default estimates it from the conversation's
characters). `brain-context-handoff.e2e.test.ts` grows it per tool result to drive
a maintenance run to its `brain.knowledge.contextHandoffTokens` budget, and refuses
a request with a context-length 400 to drive the overflow handoff.

When a test must place a clock advance or a restart precisely, the optional
`beforeReply(runId, turn)` hook runs after the puppet selects its reply
and before it sends it. Wait only for a bounded test signal and release
it in a `finally` block so a failed assertion cannot strand the model.

Old decision cassettes remain recovery fixtures for explicitly seeded persisted
legacy datum rows. New source discovery requests use the current rubric; an old
cassette miss proves fail-open behavior rather than silently substituting an old request.

For a reply that carries almost no text, see `brain-wiki-reassessment.e2e.test.ts`.
Inspect both interpretation and organization coverage. A reply can reopen an
existing claim during interpretation and still be screened out of later
organization. The two decisions have different evidence and clocks.
The second journey reverses delivery. An isolated reply is screened before its
parent arrives. Only the later review reads the pair and updates the claim.
Run it with both an initial reply declaration and one that the collector
publishes only after the page has been indexed. In the third variant a
standalone confirmation reaches another account. A reference code and
subject identify the two records without a declared link. Only the later
read and edit establish support.
`brain-discovery-race.e2e.test.ts` publishes the page first during a low
worth verdict and then, in a separate journey, while the agent is already
reading the reply. In both cases the review must reach the new page even
when the agent supplies no target.

### The behavior table

A `PuppetBehavior` matches a run and supplies a plan. Every field present must match;
the first matching behavior wins, so put specific entries before general ones.

| field            | matches                                                             |
| ---------------- | ------------------------------------------------------------------- |
| `kind`           | the run kind (`data`, `sweep`, `verification`, …)                   |
| `flavour`        | the flavour within a kind (see the table below)                     |
| `subject`        | the run's subject, exactly (doc id, source id, sweep id, day, note) |
| `docTitle`       | the **title of the fetched document** (data / bootstrap runs only)  |
| `attempt`        | only this attempt number — for scripting a retry differently        |
| `promptContains` | a substring of the run prompt — the escape hatch for anything else  |

`plan` is a `PuppetPlan` or a function of the `RunContext`. Use the function form when the
plan needs the run's subject (`ctx.subject` is the triggering document id on data runs).

**An empty plan is a legitimate behavior** — most runs should do nothing.

### `call` and `ref`

`call(tool, args)` is one scripted tool invocation; the gateway executes it for real.
`ref(tool, path, nth?)` reads a value out of an **earlier call's real result** — necessary
because ids are minted by the gateway, not by the plan. The path is rooted at a structured
result's `data`:

```ts
ref("open_loop_create", "loop.id"); // the id the create just minted
ref("observation_note", "id"); // the observation just noted
ref("open_loop_search", "loops.0.id"); // a loop an EARLIER RUN created
ref("annotate_durable", "id");
```

Plans execute strictly in order, and progress is counted per tool name, so a plan may
repeat a tool freely. A call that the gateway **rejects** still counts as executed — a
gated write cannot spin forever.

The loop and observation write tools (`open_loop_create`, `open_loop_update`,
`observation_note`) require `annotationDependencies`; the puppet supplies `[]`
automatically unless the plan sets it.

### The note agent and the interactive agent

The note agent's turn on a quick-capture note runs on the ordinary `agent` seam,
outside the cognition queue, so its prompt carries no run envelope. `readRunContext` reads
it from its note block: kind and flavour `note`, `subject` = the note text, `detail` = the
capture day. Match it with `{ flavour: "note", promptContains: "…" }`.
Resolve relative schedules inside a function plan using `context.detail`, rather
than the bench startup date. Explicit capture timestamps at weekday and month
boundaries keep these scenarios deterministic when a suite crosses midnight.
A task the note agent completes or strikes is resolved at the gateway's clock when
the turn runs, which can be a later day than the capture day: read the Today page
for `localDay(resolvedAt)` (`local-calendar.ts`), never for the capture day.

A conversation turn — a reply in the Morning brief thread or an ordinary conversation —
runs on the interactive `agent` role. `BrainBench.start({ agent: { behaviors } })` starts the
conversation puppet (`conversation-puppet.ts`): each `ConversationBehavior` matches a
substring of the user's latest message and runs a plan with the same `call`/`ref` rules,
counting only the tool calls since that message. `bench.conversationCalls` records what the
model was given (the latest message, the system prompt, the context window). With a
`cassetteDir`, `agent: "replay"` serves the directory's `agent`-role cassettes instead.

Use `brain-recall.e2e.test.ts` for an owner search. A plan can inspect
`context.tools` to see which tools the model was offered and include
`text` on a call to send a progress update before it. The journey checks
the order of the provisional answer, independent search, original read and
citations. It also checks that an early citation cannot finish the turn
and that both Lab settings reach the same corrected original.
Use `brain-recall-bridge.e2e.test.ts` for separately cited assertions. A
current claim leads to another original in a survey. The same quotation
fails before an actual read and succeeds afterwards. Changing the source
takes the suggestion away while the old page awaits repair.
`brain-synthesis-journey.e2e.test.ts` checks joint support through the editor
and the owner conversation, including after a withdrawal.

### Observation salience (the `decision` role)

The morning recheck and `observation_note` ask the decision model three score questions
about each observation (`consequence` 0–4, `timing` 0–3, `already_known` 0–1).
`salienceDecisionPolicy([[marker, scores], …])` scripts them per observation by a marker in
its summary, and answers every other decision request at its top level so the other gates
pass. The gateway's own policy then ships, holds or drops; assert on its verdicts.

## Run flavours

`RunFlavour` values the puppet recognizes, from the run prompt:

| kind                 | flavours                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `data`               | `data.created`, `data.updated`, `data.deleted`                                                               |
| `daily`              | `daily.digest` (subject = the morning brief's day), `daily.source`, `daily.mayday`                           |
| `time_based`         | `time_based.scheduled`, `time_based.decay`, `time_based.decay.gone`                                          |
| `feedback`           | `feedback.provenance`                                                                                        |
| `synthesis`          | `synthesis.noticing`, `synthesis.collision.loops`, `synthesis.collision.temporal`, `synthesis.contradiction` |
| `sweep`              | `sweep` (subject = the sweep id)                                                                             |
| `bootstrap`          | `bootstrap`, `bootstrap.deleted`                                                                             |
| `verification`       | `verification` (subject = `doc` \| `person`), `verification.empty`                                           |
| `merge_adjudication` | `merge_adjudication`, `merge_adjudication.settled`                                                           |
| `notes_compaction`   | `notes_compaction`                                                                                           |
| `note`               | `note` (no envelope: the note agent's turn; subject = the note text)                                         |

The envelope (`Loop agent run <id> (kind: <kind>, attempt <n>).`) is written and parsed by
one shared implementation in `@omnesis/core` (`cognition-envelope.ts`), so a run's identity
survives any prompt rewording.

**The flavour does not.** It is matched from literal markers in the prompt BODY
(`readRunContext` in `puppet-plan.ts`), so rewording a Brain prompt silently drops that
lane's runs into the `unknown` arm — the puppet finishes with a no-op note and the suite
sees no rows, which reads as a brain bug. Change a prompt marker and update
`readRunContext` in the same commit. `malformed` and `unknown` are flavours too; a test
that sees no rows should check `bench.puppetCalls` for the flavour it actually got.

For a complete Noticing journey see `brain-noticing-limits.e2e.test.ts`.
It advances the synthetic clock across repeated refusals and checks the
smaller search allowance and the last page of a long read.
`brain-noticing-revisit.e2e.test.ts` follows two unanswered questions in
one owner chat. A successful retry resolves one. When an older original
arrives for the other, Noticing reads it once and skips it the next day.
For a handoff to owner chat see `brain-synthesis-journey.e2e.test.ts`. It
changes and then withdraws evidence for a conclusion that needs two originals.

## Tool cheat-sheet

Every **Brain-owned** tool's schema is **strict** — an unknown key is an `invalid_args`
error and the run continues without the write. The shared read tools (`fetch_many`,
`search_many`, `lookup_people`) are not: zod silently STRIPS an unknown key there, so a
typo'd arg surfaces as a wrong-looking result rather than an error.

```
open_loop_search(query, limit?)               -> {loops: [{id, title, state, userTask, attachedObservations, …}], retired}
open_loop_fetch(id)                           -> the loop (data IS the loop)
open_loop_create(title, description?, confidence, importance, deadline?, actors?, involved?, docs?, blockedBy?)
                                              -> {loop: {id, …}}
open_loop_update(id, state?, confidence?, importance?, title?, description?, deadline?,
                 actors?, involved?, docs?, blockedBy?, decayCheckPassed?)
                                              -> {loop}         # list fields REPLACE
open_loop_ledger_append(id, note)             -> {loopId, runId, note}
open_loop_delete(id)                          -> {loopId, deletedObservationIds}
                                                 # a user's task: error user_task
# On a user's task (userTask: true) a change to state/title/description/deadline needs
# `reason` (else error reason_required) and is recorded as a PROPOSAL, not applied.

observation_list()                            -> {observations: [...], recentlyShipped: [...]}
# On a versioned time-overlap review with Tasks enabled, only this pair and
# observations sharing its evidence or loops appear. Call observation_list({cursor})
# with each returned nextCursor until null before calling observation_note.
observation_note(summary, why?, citations, claims?: [{docId, quote}], relatedLoopIds?,
                 windowStart?, relevantUntil?, supersedes?)
                                              -> {id, userAuthored, superseded, scores?}
observation_withdraw(id)                      -> {id}
morning_brief_send(text, omittedObservationIds?, referenceDocumentIds?)  # the morning run only
                                              -> {conversationId, shippedObservations}

# Conversations and the note agent (not the Brain):
task_list(view? | query? | resolvedQuery?)    -> {today, tasks: [{id, title, state, yours, …}]}
task_create(title, description?, scheduledFor?, deadline?)
                                              -> {receipt, undoSeq, task}
task_update(id, action, note?|reason?|to?|title?|description?|scheduledFor?|deadline?)
task_undo(undoSeq)
observation_suppress(id, reason)              # conversations, experimental mode

annotate_durable(docId, claimType, claimText, evidenceDocId, evidenceQuote,
                 confidence, claimBasis, supersedes?, additionalEvidence?)   -> {id, …}
annotation_revise(id, claimType?|claimText?|confidence?|claimBasis?)         -> {id, …}
annotation_retract(id)                                                      -> {id}
annotation_supersede(id, supersededBy)                                      -> {id, supersededBy}
annotation_search(docId | personId, limit?)   -> {annotations: [...]}   # READ; makes ids eligible
                                                                        # for annotationDependencies
annotate_person(personId, …)                  -> {id, personId (canonical), …}
person_annotation_revise / _retract / _supersede — same shapes

temporal_annotation_add(when, until?, sentence, kind?, documentIds?, loopIds?,
                        personIds?, projectionIds?, evidence?, force?)      -> {id, when, precision, …}
temporal_annotation_update(annotationId, …)   -> {annotationId}
temporal_annotation_delete(annotationId)      -> {annotationId}

notes_append(text) / notes_rewrite(text) / notes_edit(oldText, newText)
schedule_agent_run(when, prompt, loopId?, onConflict?)
                                              -> {runId, scheduledFor, merged?}
                                                 # scheduledFor = the hour the run REALLY fires
merge_adjudicate(verdict, reason)             -> {candidateId, verdict, outcome, detail}
                                                 # only on merge_adjudication runs

fetch_many(documents: [{documentId}])         -> {kind:"document.batch", items:[{document:{title,…}}]}
search_many(queries: [{query, limit?}])       -> {items:[{results:[{documentId, …}]}]}
lookup_people(query, limit?)                  -> {results:[{canonicalId, displayName, …}]}
temporal_query(from?, to?, kinds?, …)         -> {items:[{id, origin, start, …}]}
```

`evidenceQuote` must be **12–500 characters and appear verbatim in the cited document** —
the quote-in-doc gate rejects anything else, so write fixture content with a quotable
sentence in it.

`kind` for temporal annotations is one of `visit | appointment | event | deadline |
reminder | expiry | episode`.

Contracts that surprised the first authors, so worth stating outright:

- **`annotation_retract` is a HARD delete**, not an invalidate-in-place. There is no
  `invalidated_at` to assert — the row is gone. Soft invalidation with an
  `invalidated_at` is the _supersession_ and _evidence-break_ path.
- **Confidence is clamped by basis** (`quoted` 0.9 / `inferred` 0.7 / `synthesized` 0.55),
  with a 0.25 floor below which the write is refused outright. The clamp is reported back
  to the model as `confidenceCappedTo`.
- **A structured refusal is an `ok` result, not an error** — `*.conflict_candidates`,
  `temporal_annotation.overlap_candidates`. It leaves no row, so the only way to observe it
  is the run's tool results (see Observation below).
- **`observation_note` refuses a `relevantUntil` that has passed** on the cognition clock
  (`invalid_args`), and in a maintenance run it must follow an `observation_list` (the
  canonical fence's collection receipt).
- **`annotationDependencies` may only name priors surfaced earlier in the SAME run**
  (by `annotation_search`, a prompt-inlined prior, or a write this run made). Anything
  else is `invalid_args`.
- **A second `schedule_agent_run` for a loop that already has a check pending on the
  same UTC day is an `error` `schedule_conflict`**, not a silent dedup — the message
  carries the pending check's id, real fire time and instruction. A plan resolves it by
  calling again with `onConflict: "merge"` (the instruction joins that check, which
  keeps its own hour — `scheduledFor` reports THAT hour, with `merged: true`) or
  `onConflict: "add"` (a second run); a plan that never retries leaves the pending
  check untouched. A merge past the stored instruction's cap is refused the same way,
  with `add` as the only retry.

### Gated writes

| gate                | applies to                                                 | rejection                                                             |
| ------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| quote-in-document   | every annotation / observation claim                       | `error` `evidence_not_found`                                          |
| entailment          | annotations, temporal; observations at the morning recheck | a rejected observation is dropped `unsupported`; an outage fails open |
| one-belief conflict | annotate/revise on the same claim type                     | structured `annotation.conflict_candidates`                           |
| authority           | any tool the run's workflow lacks                          | the tool is **absent from the toolset** — the call never lands        |

The entailment role is unassigned by default. Pass `entailment:` to `BrainBench.start`
to drive its reject arm.

### The worth gate (the `decision` role)

Before a claimed `data` or `bootstrap` run about an email starts its agent turn, the
drainer asks the `decision` model for a worth score and settles a low-scored run with no
agent turn at all. The role is unassigned by default, so the gate is absent. Two ways to
drive it:

- `decision: { policy }` starts a scripted stand-in for the TypeSafe decision API
  (`decision-server.ts`) and assigns `typesafe/jev-1.13.0` against it, so the production
  client, key lookup and URL policy run. `policy` is a function of the request (answers, or
  `{ httpError }`) or `{ cassetteDir }`, where a miss is an HTTP 422 naming the fingerprint.
  `bench.decision.calls` records every request and reply; `bench.decision.refuseWith(529)`
  opens an outage, which the gate absorbs by failing open (`unavailable`).
- `decisionBackend: "replay"` answers from the universe's `decisionCassettes` with no
  server at all.

`worth-gate-mail.ts` is the invented mail table both lanes share: each email's score, the
exact request the gate sends for it (built with the gateway's own rubric), and the
`loops-test-life` replay cassette generated from it
(`npx tsx scripts/write-worth-gate-cassettes.mjs`). A gated run is `completed` with
`usage: null`, no transcript and no puppet call; `obs.runs()` items carry `gateVerdict`, and
`obs.run(id).decisions` carries each judgement with its request and reply.

## Observation

`bench.obs` wraps the production read surface — use it rather than raw SQL wherever a
route exists, so each bench run doubles as a contract test:

```
status() statusOf(path) pulse() runs() run(id) settledRuns(kind) scheduled() runKinds()
bootstrapStatus() bootstrapTimeline() startBootstrap()
transcripts() transcript(f) promptFor(runId) decisions()
executedTools(runId)          <- every tool call a run made, WITH the gateway's answer
runForDoc(docId) diffFor(runId)
loops() loop(id) ledger(id) loopsMatching(marker) retiredLoops() productLoops() productLoop(id)
observations() observation(id) observationsMatching() wouldPush() observationOutcomes()
morningBrief(day?) tasks(view) task(id) createTask() taskAction(id, body) undoTask(seq)
tellNotes(day) conversations() conversation(id)
docAnnotations(docId) personAnnotations(personId) dependents(store, id)
timeIndex() temporalWindow({from,to}) timeIndexWindow({from,to})
spend() mechanismSpend() coverage() calibration() notes() sweeps()
```

**`obs.executedTools(runId)` is how you observe anything that leaves no row.** A structured
refusal and an authority denial are both invisible in the stores by definition — the first
was never written, the second never had a tool to call. Both appear here: the refusal as a
`structured` result (`*.conflict_candidates`), the denial as an
`unknown_tool` error. `bench.puppetCalls` records only what the puppet EMITTED, so it can
never show you either.

**Shapes differ between surfaces on purpose — and sometimes between the LIST and DETAIL
route of the same surface.** The admin loop _list_ echoes `docs`/`actors`/`involved` as raw
id `string[]`, while the loop _detail_ route and `/loops` both enrich them into refs. The
admin observation _list_ returns `citations: string[]`; the _detail_ route resolves them to
`{id, title, sourceType}`.
`/admin/brain/time-index` serves the storage row (`precision`, unix-ms) while
`/temporal/window` serves display items (ISO `start`/`endExclusive`, an `origin`). Check the
route before trusting a type.

Ordering and limits that shape how a test must read:

- `obs.ledger()` pages **newest-first**; the ledger inlined by `obs.loop()` is **oldest-first**.
- Both temporal window routes cap a query at a **400-day span**; wider is a 400.
- `obs.task(id).history` is **newest-first**; each event carries the `surface` it came
  from (`tasks`, `conversation`, `note`, `brain`) and, from a conversation, its id.
- `obs.taskAction()` and `obs.undoTask()` return the raw response, so a refusal's status is
  assertable: a missing task is 404, an invalid command 400, a suggestion the user has not
  accepted (`not_owned`) or an undo that is not the latest change 409.
- `pulse.counts.queuedRuns` counts only runs whose `next_attempt_at <= now`, so a run
  sitting inside its debounce window is **not** in it — `upcomingRuns` carries that.
- A push enters the durable change journal. The next maintenance tick can schedule work.
  `drainUntilQuiet` checks pending maintenance as well as queued runs. Only the fallback
  queue without knowledge maintenance buffers wakes in memory (`pulse.counts.bufferedWakes`).
- `GET /admin/brain/clock` reports `now` as an **ISO string**, not a number.

For state with no route — consumption edges, engine-state markers, evidence sidecars —
use `bench.sql` (a read-only handle).

Whole-state comparison is `snapshotBrainState(bench.sql, epoch)`, which renames minted ids
to per-kind ordinals in an order the test controls, so a golden is comparable across runs.

## Driving the engine

```ts
await bench.push(doc); // create, or update on a repeated externalId
await bench.update(doc, "new content"); // an update transition (diff-carrying run)
await bench.deleteDoc(docId); // the real delete route, cascades and all
await bench.pushAndSettle([a, b]); // push + drain, returns gateway doc ids
await bench.drainUntilQuiet(); // progress-based; fails loudly on a stall
await bench.restartGateway(); // seeds the saved virtual clock before maintenance starts
await bench.patchConfig({ brain: {} }); // several knobs are read per tick
await bench.clock.advanceDays(1); // requires clock: "virtual"
bench.clock.localDay(ms); // the day key the rhythm markers use
```

`drainUntilQuiet` takes `{ timeoutMs, stallMs, includeUpcoming }`. `includeUpcoming`
defaults to **true**: it also waits out runs that are pending but not yet due, which is what
stops a bench racing past a debounced run of its own. Pass `false` when the test
deliberately parks work in the future (a scheduled follow-up, a decay check) and wants to
assert it is still parked.

Arranging state no enqueuer can produce — a crashed run, a settled merge candidate, an
attempts-exhausted row — goes through the write path:

```ts
bench.withWriteHandle((db) => {}); // a bounded, deliberate injection
bench.seedRun({ id, kind, payload, dedupeKey, status, attempts, nextAttemptAt });
bench.seedRuns([...]); // ONE transaction — required when claim order or concurrency is the subject
bench.runRow(id); // the raw row: unix-ms, not the rendered ISO
bench.runPayload(id); // what the enqueuer actually wrote
bench.pendingDedupeKeys(); // the enqueue-side probe
bench.markers.get(key); // also clear(key) and waitFor(key, predicate)
```

**`bench.markers` is how you observe a rhythm pass.** Every periodic lane's due-gate is a
`cognition_engine_state` row, written LAST in the pass — so a marker moving proves the
pass's enqueues already landed. `drainUntilQuiet` returns as soon as the QUEUE is quiet,
which can be before an enqueuer has ticked at all, so "advance the clock, sleep, assert
nothing new" proves nothing. Gate on the marker instead.

`brain-temporal-recovery.e2e.test.ts` holds the fifth attempt of an overlap
review through a sweep, then uses `bench.restartGateway({ signal: "SIGKILL",
whileStopped })` to interrupt the synthetic gateway and release the reply.
The next sweep replaces that claim once. An overlap with excluded evidence
waits until the shared interval ends and settles without a puppet call.

`drainUntilQuiet` polls `/admin/brain/pulse` and the durable maintenance buffers.
Run settlement or a change in maintenance phases, input generations, batch revisions
or cascade cursors resets its stall timer, even when the pending total is unchanged.
No-op timestamps do not reset it. Under a virtual clock, when the only work left is a
pending run deferred less than 15 s ahead (a preflight that found its inputs changing,
a retry backoff), it sets the clock to that run's retry time, since a frozen clock would
never make it due. The overall timeout remains fixed. A stalled engine fails with actual queue and buffer
contents rather than passing unfinished work as quiet.
Never replace it with a fixed sleep.

## Gotchas

- **`compressCognitionCadences()` must run at module scope**, before the gateway boots —
  the spawned process inherits the env. Maintenance and legacy ingestion both consume
  these cadence overrides; a constructor override takes precedence.
- **Bench tests ARE typechecked** — by `packages/collector/tsconfig.tests.json`, which the
  `npm run typecheck:tests` CI lane runs over what the package tsconfig excludes. `npm run
typecheck` alone will not see them, so run `typecheck:tests` before pushing.
- **Ambient arrivals are real interpretation work.** Settle the boot corpus before
  asserting on a stimulus, and select its source revision with `runsForSource` rather
  than counting all synthesis runs. Use the explicit `initialInventory` option when
  the scenario needs a corpus that predates Brain activation.
- **An unmatched run is silent by design** — the puppet finishes with a note. If a test
  sees no rows, check `bench.puppetCalls` for the flavour it actually got.
- **The virtual clock only exists when `clock: "virtual"`**; `POST /admin/brain/clock`
  400s otherwise. It is **frozen between `set()` calls** — wall time never moves inside a
  phase, so two writes in one phase carry identical timestamps and nothing may assert that
  one is later than another. Pass `initialClockMs` with `clock: "virtual"` to start
  at a historical instant before the scheduler can reserve future work. Otherwise the
  bench uses wall time at spawn. Both modes ignore inherited clock settings.
  `bench.restartGateway()` supplies that initial instant or the last explicitly set
  instant through `OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS` in its own child environment,
  so work admitted during boot uses the same instant. The initial-time scalar is read
  only with `OMNESIS_BRIEFS_VIRTUAL_CLOCK=1`. Each bench owns its child's clock mode and
  leaves the caller's clock environment unchanged. A clock-driven bench usually also wants
  `brain.derivationBarrier: "0s"`: the barrier defers a data run to `now + 30m`, and under
  a frozen clock a deferred run can never age into being due.
- **`drainUntilQuiet()` is not enough to see a rhythm pass fire.** It returns as soon as the
  queue reads quiet, which can be before a periodic enqueuer has ticked. Gate a clock
  advance on something the pass itself writes — the rhythm markers in
  `cognition_engine_state` are written LAST, so a marker moving proves the enqueues landed.
- **Scan new bench files for fixture identifiers.** Add exact path-scoped entries in
  `privacy/pii-allowlist.json` only for invented names the scanner reports. A file's own
  SPDX copyright header is exempt and needs no header-name entry. Edit that JSON **textually** — a
  parse/re-dump round-trip un-escapes em-dashes and churns ~40 unrelated lines. The scanner
  matches two-word windows, so `Cedar Grove Supplies` also trips as `Grove Supplies`.
- One bench boots one gateway subprocess. Group tests that can share a boot into one
  `describe`, and prefer several tests per bench over several benches per file.

### Scorecard instrument availability

The loop scorecard's scripted lane drives current source maintenance through real
frontiers and canonical tools. Legacy retry fixtures remain explicit recovery
scenarios. The HTTP model scorecard lane refuses startup: its per-document spend
reservation cannot bound historical discovery, batched sources, owner reviews or
continuation runs. Re-enabling that lane requires reservation before each actual
model run and usage settlement exactly once per run, including failed and continued
segments. This restriction does not change other separately budgeted evaluation
commands.
