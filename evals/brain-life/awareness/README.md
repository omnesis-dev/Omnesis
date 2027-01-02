# What can the first brief tell the owner?

This development benchmark checks the first **Today** and **This week** highlights from the production orientation reader. It replays a fictional slice of Sacha Bellamy’s life in a new, migrated gateway database and disposes of the database immediately. No gateway, model or network is needed for the default command.

```sh
node --import tsx evals/brain-life/awareness/index.mts
```

There are 42 readings at 24 instants. June follows two groups on the same walk, a recorder loan, disappearing storage permission and a corrected release. Autumn follows an accessible exhibition through the London and New York clock changes. The series includes a private source filter, Tasks switched off, two calendar copies of one booking, a cancelled lift, a cross-midnight transfer, the same local hour twice, a past-dated arrival and a booking removed seconds before handover. The later episodes are a separate synthetic branch of the development story.

[Opening cost](COST.md) compares database work and checks that the entire view stays identical.

## Can a longer update earn a spare place?

```sh
NODE_ENV=test node --import tsx evals/brain-life/awareness/spare-updates.mts
NODE_ENV=test node --import tsx evals/brain-life/awareness/transfer-updates.mts
```

This offline development replay runs three projects under 21 conditions
and six questions, including a blank opening. The 378 readings share their
stories. In 108 readings a full project update can usefully fit in spare
space. The others include an unrelated question, a booking, a correction,
excluded or expired evidence, a week boundary and a fact already present in
the overview. Nine targets have a shorter summary in the overview already.
Some project labels are absent or deliberately wrong. With two active pages
the replay varies date, insertion order and page ID separately.

The second replay changes the stories and languages. It pairs an
owner project with a newer announcement on a similar subject in French,
German, Spanish, Greek and Japanese. Each of five stories has seven
conditions and seven questions, including an explicit question about
the announcement itself. Of 245 readings, 135 have a target and 110
call for leaving the extra space empty. A wrong topic when the right
one is available counts as both missed and irrelevant. A correctly
empty result on an unanswerable question is a separate measure.
A separate `wrongLabel` group adds 35 readings in the same five
stories. Only the announcement remains, wrongly marked active.
These fixtures have informed the selection rules. Use them as
development comparisons.

Each replay publishes the original documents and wiki pages in a fresh
in-memory database. It scripts the verification verdict. It checks the
rendered statement including the last condition, its horizon and every
supporting link. It records an irrelevant addition even if the fact itself
is well supported. A separate control compares the appointments, timing
notes and proposed originals before and after the wiki updates.
The timings measure the local reader only. To compare selectors, run this
same pair of files on each revision. Scores describe this particular selection
problem. They do not measure the model's answers or everyday prevalence.

## What reaches the model during edits?

```sh
NODE_ENV=test node --import tsx evals/brain-life/awareness/dispatch.mts
```

This separate timing check edits one task 144 times on a fresh synthetic gateway. Pass the number of edits as an optional argument, for example `dispatch.mts 768` for a longer run. Each edit is immediately followed by a new conversation on another subject. A scripted model captures the first request. There is no paid inference. Run it as an E2E job on hosts with managed checks.

`sent` counts questions that reached the model. `failed` includes questions that never arrived and turns that reported an error, even after delivery. `duplicate` counts questions seen more than once. `stale` counts prompts containing any previous title. `omitted` counts delivered questions with no recognized title. An optional highlight can safely disappear when the reader cannot confirm a stable view. The script exits unsuccessfully on a failure, duplicate or stale title. Timing varies with host load. Use the fixed guard tests in the agent and gateway packages for deterministic coverage.

## What the measurement covers

- The fixture writes originals through document ingestion with source-declared projections. It creates owner tasks and accepts, edits or completes suggestions through the task store. It saves short curated pages through the knowledge store. Scripted verifier attestations bind exact statements, placement and versions. One statement stays unverified. A corrected source has a separate checkpoint before its replacement page exists.
- A short life overview is fixed across the series. The production reader supplies the overview and page directory, followed by the actual compact block. Reads use the specified instant and caller zone. The machine clock still governs ingestion bookkeeping and elapsed time. This checks selection and rendering from stored evidence. It cannot establish how well the background writer discovers those facts, how quickly a request reaches the model through the worker queue, or what a normal conversation does with its tools.
- The hand-written [key](key.mts) assigns up to three priority facts to each horizon and permits other relevant facts. Earlier days of the local Monday–Sunday week count. Anything overlapping today belongs in Today alone. The [scorer](score.mts) checks the authored windows independently of the production date helpers. A task’s planned day differs from a deadline. A page uses the date of its active original. Message arrival and page edits do not renew old evidence.
- **Recall** counts distinct priority hits over assigned priority facts. **Precision** counts unique eligible hits over emitted entries. **Priority precision** uses priority hits alone. **Factuality** counts correct entries before deduplication. Two calendars repeating the same true fact earn one precision hit and two factuality hits. A missing list cannot inflate recall. A zero denominator returns `null`.
- Each hit needs the exact short statement, appropriate kind, correct date and time, evidence identity and horizon. The scorer checks the status, text and references in the model-visible row. Timed bookings need both endpoints, with the correct offset for each repeated local time. A date-only task needs its calendar day. A task or wiki update needs its own link and every supporting original in the fixture. Either calendar can establish a mirrored booking. References identify the supporting records. They do not confer permission to answer or cite an unread original.
- The report includes per-case misses and issues, aggregate counts, incremental UTF-8 bytes and UTF-16 units, and synchronous read times. The hard limits are three entries per list and 1,350 UTF-16 units for the entire extra block, including its framing and references. Timing is descriptive. The probes reuse one story and database, so the observations are correlated.

## Optional manual reader comparison

This separate diagnostic uses 20 questions in both arms, comprising 15 short supported phrases and five unavailable controls. It measures literal extraction from a frozen first context and safe abstention. It offers no tools. Scoring requires the expected identifying phrase and a verbatim quote containing the full supporting label. A correct guess without its passage fails. Positive questions whose evidence was absent count against the assigned denominator, even for a sensible abstention. Inspect `available` to distinguish selection loss from reading loss. Free-form paraphrases can fail this deliberately narrow rubric.

Set `RUN` to a **new** absolute path outside any checkout in a private scratch directory and `GUARD` to the absolute executable path of the local quota policy. Freeze, inspect the unstarted report, and only then opt into paid calls if desired.

```sh
node --import tsx evals/brain-life/awareness/index.mts freeze "$RUN" "$GUARD"
node --import tsx evals/brain-life/awareness/index.mts report "$RUN"
node --import tsx evals/brain-life/awareness/index.mts live "$RUN" "$GUARD" 2
node --import tsx evals/brain-life/awareness/index.mts report "$RUN"
```

Freeze stores the exact paired packets. The overview arm retains the same overview and page directory. The briefs arm adds only the highlights. Order alternates. The isolated managed reader receives a fixed instruction, time, zone, context and question. No answer key, case identifier, future snapshot, other arm or scoring feedback goes to the model.

Only `live` invokes the configured Luna model. The final argument limits **individual calls**, defaults to one and cannot exceed 40. Every call requires a fresh zero exit from the same guard. The locked private journal seals the plan, each reservation and each result independently. Repeating the command in the same directory skips all reserved calls, including failures and interruptions. Lost or modified receipts stop replay. Keep failed directories for diagnosis. A new directory represents a new experiment and budget.

The report distinguishes pending, interrupted, malformed, unsupported and incorrect answers. Token totals include recorded invalid replies. Missing usage is unknown. The paired input-token difference uses completed pairs only. The prompt here is shorter than the full gateway prompt, and cache hits and wall times may vary with order. These are token counts and elapsed time, with no price assumptions.

### Comparing input costs

The reader, passive and arrival reports keep `inputTokens` or `input` for uncached tokens and `cachedTokens` or `cached` for cache hits. Use `totalInputTokens` or `totalInput` for the sum. Each paired difference compares the same cases on both sides. Earlier reports included only uncached tokens in these differences. In the current reports, changing the cache hit rate alone leaves the total difference at zero.

| Comparison                    | Total input difference  | Uncached input difference       |
| ----------------------------- | ----------------------- | ------------------------------- |
| Reader, briefs minus overview | `pairedInputTokenDelta` | `pairedUncachedInputTokenDelta` |
| Passive, direct minus blank   | `directExtraInput`      | `directExtraUncachedInput`      |
| Arrival, direct minus blank   | `inputDelta`            | `uncachedInputDelta`            |

## Separate crowded-week benchmark

```sh
node --import tsx evals/brain-life/awareness/pressure.mts
```

This offline development series has its own story, [targets](pressure-key.mts), migrated database and score. It does not alter the 42-probe regression series or its reader assignments. Sacha is preparing a December sound tour. Thirty-two prompts at ten instants compete for the same three slots per horizon in the Newfoundland time zone.

One message establishes two obligations. One call appears on two calendars. Two calibrations have identical titles and different times. A recording spans midnight. A cancelled read lands between a room change, a lost permission and a corrected proof sheet. One entry pass combines the building rule and a named roster. Losing either original must remove the conclusion, even when the newest original is still visible. Suggested, snoozed and completed obligations have explicit negative checks.

For each question the key specifies the facts needed to address it. Passive prompts ask for no scheduling help, so their targets follow a separate convention. They favour an active or imminent owner event, today's outstanding commitments and the next filing. These priorities are judgment calls. Report passive and targeted probes separately. The key does not use production ranking weights.

The report separates factual precision from priority recall, which can diverge sharply under competition. `allTargets` requires every requested fact in one reading. `firstRelevant` checks the first entry of each horizon with a target. `safeControls` checks the two no-target readings for invalid output. It cannot prove what a reader would say. The output also reports the candidate counts before the three-slot limit using the fixture's own activity, permissions and date ledger. The 32 probes share one chronology. The pressure lane has no model invocation.

When two appointments have the same title and start time, the pressure scorer resolves the displayed calendar reference before checking the end time, status and horizon. A task or page needs its own reference as well as the documents it depends on. Two calendars can describe the same call. Each eligible copy identifies that one call. A matching-records caution requires both eligible copies in the same row. Combining references to different bookings earns no credit.

## How much does the question change selection?

Run `node --import tsx evals/brain-life/awareness/budget.mts` for the offline cost of cutting either horizon to one, two or three rows. The scorer sees the remaining wording and links. This measures a cut to an existing ranking. It cannot show what a system optimized for two rows would select.

The passive experiment snapshots both histories under a blank question at all 34 instants before loading a separate set of 40 prompts. It reopens the corresponding database for each direct request, verifies that the passive rendering is unchanged and allows only highlights to vary between arms. Both packets keep the same pre-question directory, even if selecting the highlights would normally remove a duplicate link. A warning about matching records requires both current calendar copies of the same fixture fact. It scores 61 requested facts and 12 unavailable details. Twelve facts require multiple records. Repeated observations at one instant count as correlated measurements.

```sh
node --import tsx evals/brain-life/awareness/passive.mts
entry=evals/brain-life/awareness/passive.mts
node --import tsx "$entry" freeze "$RUN" "$GUARD"
node --import tsx "$entry" live "$RUN" "$GUARD" 80
node --import tsx "$entry" report "$RUN"
```

Only the last three commands use a journal. Use a fresh absolute directory outside Git and the same external quota guard as for the reader experiment. A reservation is spent even if no answer arrives. Retain the original code for later reports. Input order alternates by question.

Availability checks what the displayed highlights establish before asking a model. Answer recall uses the requested facts as its denominator. Answer precision uses the details actually asserted. Grounded answers also need the matching displayed references, including both operands of a comparison. This is a test of extracting short values. The reader gets no tools and cannot verify a citation against an original. Joined answers can lose credit for separate fields. The gateway experiment below tests real evidence use.

### Which wiki links change when the directory stays fixed?

The ordinary owner prompt omits a directory entry when a highlight already shows that page. Pairing one view's directory with the other view's highlights can therefore hide a link or show it twice. This can affect how easily the reader finds a page. The paired results measure selection under a fixed directory. They cannot tell us how two independently rendered prompts would compare.

The offline passive command reports `directRoutes` for the 40 direct packets. The offline arrival replay below reports `blankRoutes` for the 12 blank controls. Each compares the constructed context with the same highlights in their ordinary view. It counts structured wiki links in the overview's related pages, page directory and highlight rows, including Earlier. Free text, separate page suggestions and tool responses are outside this check.

`views` counts comparisons and `changed` counts views with any change in link counts. `lost` and `added` count distinct page links disappearing or appearing per view. `repeatsAdded` and `repeatsRemoved` count changes to copies beyond the first. Moving a link within the directory leaves these counts unchanged. These diagnostics use the current development replay. They do not change model inputs or rescore earlier answers. Use the original pinned checkout to report a saved run.

## From the overview to an answer

Run `node --import tsx evals/brain-life/awareness/arrival-replay.mts`
to measure first-question evidence locally without inference. For every
snapshot it renders the real overview, reopens eligible short originals
through the document port, validates the final rows against the frozen
inventory and checks the exact version of each citation receipt. Compare
the sources considered (`proposed`), those that fit (`opened`), the number
unrelated to the proof or its supporting context (`offTopic`), requirements
covered and total highlight characters. A dated `Earlier` row may supply a
missing link. This replay bypasses deadlines and model dispatch. Use the
four conditions below to measure actual delivery, use and answers.

A secondary `crossCheck` looks for a separate statement that identifies
a person, subject or rule in each world. For example, a timed handover may
supply both requested values but leave the family relationship implicit.
The extra check counts that relationship only when one passage states it.
Report it at opening, after the first lookup, across all reads, and in the
accepted quotes. `provenWithScope` requires both the original proof and
this additional quote. The development check was added after inspecting
misses. Some statements are redundant for an ordinary reply, so it never
changes the original correctness or proof scores.

Six pairs of fictional situations vary one decision-relevant fact at a time. Each pair shares its question. All four conditions see the same question and original records, including their IDs, in fresh owner sessions. Each condition comes first three times. Every ordered pair of consecutive conditions occurs equally often.

- `originals` restores the database before any wiki or overview was written and withholds the automatic calendar highlights from the model. The agent can search and open the originals through ordinary owner tools.
- `blank` adds a published wiki, a life overview and highlights selected before seeing the question.
- `focused` lets the question affect the highlights. Links still require a read before the agent can cite an original.
- `direct` uses the ordinary question-aware path, which can open up to three short originals in place. The agent can give a tentative answer from these passages and skip fetching them again. It still has to search the corpus before citing them.

The synthetic verifier establishes the maintained state. This experiment follows [Hatchery's comparison with direct retrieval](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory). Compare `blank` to `originals` for the combined effect of adding maintained views and automatic context, `focused` to `blank` for selection and `direct` to `focused` for opening. The last comparison includes the instructions and any extra text that comes with an opening. The selection rule rewards additional question terms covered within each horizon, a simple proxy for aspects in [search diversification](https://www.dcs.gla.ac.uk/~craigm/publications/santos2015ftir.pdf). The opening check follows [Recall Is Not Enough](https://arxiv.org/abs/2607.00725) in looking for the information in the final model input.

The report’s `comparisons` section follows these three steps in order. Each compares the same situations across two conditions. A situation enters `paired` once both sides have a recorded request or outcome. A failed or interrupted exchange counts as a miss for `proven` and `firstPassProven`. If only one side has run, the situation is `unpaired` and awards no win. If neither has run, it is `unstarted`. Each side’s failure counts cover all assignments.

Read counts compare only situations where both sides proved the answer. Check `fewerReads` and `moreReads` separately since equal gains and losses cancel in `retrievalDelta`. Token deltas cover only `metered` pairs, where both exchanges completed with usage for every request. All deltas are sums of the variant minus the baseline. Total input includes cached tokens. The older `pairs` field still compares completed `blank` and `direct` exchanges, combining selection and opening.

Freezing binds a digest of the managed CLI version and its sanitized model entry. A live batch must prepare a matching catalog before any exchange starts. Dry rehearsals and reports require no model access.

For the three controls the gateway receives a neutral placeholder so automatic opening cannot give a hidden read receipt. The bridge restores the question and its normal page suggestions from the frozen database before inference. It checks the original root and observed highlights. The same links on a whole overview may arrive in a different order. The comparison still requires identical prose, version, titles and references. The controls get the focused order verbatim. The page directory can change when the question changes or when a page already appears in a highlight. For all three conditions with a wiki, the bridge holds the directory fixed at the one the real direct prompt receives. Only the highlights vary. It checks the surrounding prompt, question and tool schema for consistency. The direct condition uses the real question throughout. Its opening may drop optional timing hints to fit the shared limit. It must match the source body, ID and position for every marked row.

```sh
entry=evals/brain-life/awareness/arrival-run.mts
node --import tsx "$entry" dry "$DRY" 4
node --import tsx "$entry" report "$DRY"
node --import tsx "$entry" freeze "$RUN" "$GUARD"
node --import tsx "$entry" live "$RUN" "$GUARD" 48
node --import tsx "$entry" report "$RUN"
```

For a follow-up on the owner path, add `--direct` as the final argument to **every** command above. Use a fresh directory for each candidate and at most 12 exchanges per command. This locks the assignment to one ordinary owner chat per situation. A mismatched journal fails before a model request. The report keeps all twelve slots and six pairs. It omits comparisons with absent arms. It does not reuse a control conversation, even if its question matches. Use a full four-arm trial to compare with and without a wiki. Use the pinned checkout of the original study to verify an older journal.

Use `--fresh` instead of `--direct` on every command for a [second fictional life](arrival-fresh.mts). Use a new private path and set the live count to 12. The same clock, owner tools and four-request limit apply. Each of 12 snapshots has 18 calendar entries, 24 supporting notes, one biography, 12 maintained pages and a life overview. The runner captures every passive view before importing the questions. It binds the scoring file by digest and only imports it when reporting a live study.

The six pairs each vary a single original, following the directional tests in [CheckList](https://aclanthology.org/2020.acl-main.442/). Eight requests have two supported values, two need clarification and two lack a confirmed answer. The latter four still require quotations. Report both halves passing together and keep the 12 assignments in the denominator, including any interrupted cases. The checker uses finite answer aliases, explicit terms in quoted passages, and patterns for the two alternatives and for disclosing a value. It can miss paraphrases or accept a misleading use of the right words. The [scripted test](../../universes/sacha-bellamy/_build/memory-arrival-new.test.mjs) checks all 17 relationships against the actual sources and swaps paired replies as a negative control. This small public sample can check transfer to a different story, but its questions share one setting and repeated attempts cannot demonstrate independent generalization.

Compare the first action, quotes and decisions on the same situations before counting saved searches. Mark an answer that overlooks another plausible subject separately, even when it comes with a valid quote. This adapts [WIRE](https://arxiv.org/abs/2605.27784) to the owner prompt and [JET](https://arxiv.org/abs/2611.22539) to stopping after sufficient evidence. The prompt, visible page suggestions and model sampling can each affect the next tool call. A repeated development comparison cannot isolate a particular phrase or establish a general accuracy rate.

Use distinct fresh private paths outside the repository for the scripted and live journals. The dry run exercises all four arms of one situation. It searches the corpus before citing automatically opened originals or passages from a separate read. The receipt keeps the distinction between a body available in the first prompt (step zero) and the later response where the citation was accepted. Search previews confer no citation credit. The live limit counts exchanges. Each may spend up to four individually guarded model requests. The 48 exchanges therefore allow at most 192 requests. Inspect first action, necessary clarification or abstention, joint accuracy, visible readings, accepted quotes and retrieval count separately. Annotation calls count as tools. A citation to a page can satisfy a requirement only through an authorized delivered claim. The benchmark uses a structured reply format and a small fictional library. It cannot evaluate the quality of free-form conversation or the writer that would produce such a library.

For a clarification about an ambiguous job, the disclosure check covers candidate locations and locker numbers in the answer, quote, author, note, title and any preview attached to the citation. Title and preview text can fail that check but cannot establish a supporting read. Older runs did not record these extra fields.

The `proven` score requires the correct action and a quote covering each required relationship. All the terms for one relationship must occur together in a single passage from an eligible source. Different relationships can use different passages. An unrelated accepted quote, a citation without a matching delivered passage or a failed annotation batch disqualifies the exchange. If an older receipt records a tool failure without identifying its kind, rerating treats that failure as unresolved. This term check can miss paraphrases and cannot establish semantic entailment.

Before starting the reader clock, wait for the exact document revisions to be indexed and for the people backlog to clear. Restoring the same image can otherwise race per-document commits during the first chat. This measures a settled reader. Each startup has a sealed receipt. `setupMs` accumulates measured wall time from launching the exchange through the first observed opening or setup failure, including the admission check. `coldFailures` counts failures before any opening, including interrupted setups for which duration is unknown. `interruptedSetups` counts that subset. A later success still costs a restart and loses first-pass credit. Only a nonzero exit from the quota guard before dispatch counts under `quotaRefusals` and preserves first-pass credit. A missing exit, cancellation or failed model catalog check counts as a setup failure. The direct arm distinguishes missing overview and highlight sections from a malformed replacement. The gateway still applies its ordinary time limit and may withdraw optional context at any dispatch.

Opening coverage counts the required relationships present before retrieval. First-read coverage includes these plus the first retrieval, even if an annotation attempt came first. Use `openingMeasuredChats` as the denominator for observed openings. The report counts failed annotation batches separately from individual error codes. The journal records first-dispatch status **before** changing the highlights. Compare `firstDispatchReady` with `observed`. For the control, an intact opening has no maintained overview. The bridge checks the unique calendar block before removing it. Each arm’s `firstDispatch` separates missing overviews, missing or changed highlights, other mismatches and openings still unobserved. If the bridge refuses an opening before model admission, rerun the same live command with the same journal. An earlier miss stays recorded. The `proven` count includes answers obtained after an unbilled restart. Use `firstPassProven` for the stricter measure over all assignments and `firstPassProvenWithinOneRead` for the same measure with at most one retrieval call. A guard refusal before the first opening records no observation. A started model request is never repeated.

## Which originals can be read immediately

Run two offline development probes from the repository root. Neither sends a model request.

```sh
node --import tsx evals/brain-life/awareness/links.mts
node --import tsx evals/brain-life/awareness/links.mts same-day
node --import tsx evals/brain-life/awareness/links.mts companions
node --import tsx evals/brain-life/awareness/links.mts focus
node --import tsx evals/brain-life/awareness/arrival-replay.mts
```

The first probe supplies the production highlight selector with 12 fictional situations. For each question it varies the older evidence seven ways. There is a standing connection, a previous visit, both together, equally plausible alternatives, an unrelated note, an undated past occurrence, or that occurrence alongside standing context. Only three variants call for an older observation. Each repeats in reverse order with remapped IDs as a consistency check. This leaves 84 observations on 12 situations.

`current` counts proposals to open the current record. `supported` counts useful older highlights out of 36 intended connections. `pair` requires both originals proposed in order with a dependency on the current one. `extra` counts other older highlights, `previous` the subset about earlier visits, and `nearby` proposals for the distracting recent record. `characters` is the change in UTF-16 code units across all displays. This probe starts with prepared observations. It cannot measure interpretation, actual delivery, citation or answer quality.

The `same-day` variant supplies another 18 stories in six languages. A nearby event competes for attention on the same day. The seven variants per story give 126 cases including 54 intended connections. The `companions` variant adds 14 independently authored situations in seven languages, 98 cases with 42 intended connections. In each set, two controls per story hold the observations fixed and change the question. `soloHits` counts proposals for just the neighbouring event’s target, `soloExtra` tracks cases also suggesting a different record, and `both` counts comparisons offered both events. Score the controls separately. Remapped IDs and reversed input order must give the same outcome. These cases guide development, so use a separate frozen set to check generalization.

The `focus` probe keeps two current events and two standing notes in each of 16 fictional stories. Two questions need just one record. Two ask for the current event and a different specific detail from an earlier note. In the last two variations that note is absent. Missing cases count the available record and any unnecessary proposal. They can never count as complete. Score 128 available targets in 96 openings, with reversed input order and permuted IDs as a stability check. Count every extra proposal, including useful background the question did not ask for. `exact` counts complete openings with no extras among the 64 answerable questions. Proposals precede the live access checks, so these figures cannot establish delivery or answer quality.

The arrival replay opens a copy of each of the twelve arrival database images, constructs a real owner view and attempts to read each proposed original through the production reader. It validates the positions, exact bodies and dependencies of opened originals. Count additional cross-checks separately from required facts and off-topic originals. This measures available evidence before a model response. Only a full chat run can measure whether the model actually uses it.

## Can a closed checklist change today's brief?

Run `NODE_ENV=test node --import tsx evals/brain-life/awareness/checklists.mts`. The fictional lending desk has four bookings and two open tasks. A cart pickup and a globe handover exchange days and change locations between Wednesday and Friday. Both are then withdrawn and rebooked under the same IDs. A demonstration in progress and a previous day's inspection provide two more controls.

At each of four instants, copy one migrated in-memory database five times. Add 0, 12, 16, 30 or 32 closed checklist records. Each contributes two document projections, one planned start and one deadline. All are completed or cancelled. The groups fall before and after the current time, and on Tuesday and Friday. `depth` limits the number of imported items per group. These are deliberately crowded dates. This is one correlated development story.

- Compare a greeting and three specific prompts at each instant through `prepareTurnContext` with its direct read port, without optional original reads, a server or a model. For the greeting, the target is every active entry in this small fixture. The other targets are the named facts. Withdrawal requires absence. The targeted question with both bookings withdrawn can pass with no matching rows.
- Count the 14 live appointment slots reaching calendar selection across the four instants. In the guarded prompt, each horizon has 22 requested facts across 16 views. Require exact wording, time, status, horizon and source or task link. `updated` counts requested facts after the move and rebooking. `withdrawnRefs` counts previously active references still visible after cancellation. `complete` requires all targets and zero incorrect or duplicate rows. `bookingErrors` counts incorrect rows linked to a known booking.
- For every history size, require all targets to survive and the brief to match its quiet counterpart byte for byte. Check `identical`, `retained` and `lost` alongside row accuracy. Fewer bytes can mean missing facts. `bytes` sums UTF-8 bytes across all views. Each entire brief must fit in 1,350 UTF-16 units with at most three rows per horizon.

This adapts [CheckList](https://aclanthology.org/2020.acl-main.442/) to changes that should leave an answer unchanged and [LongMemEval](https://arxiv.org/abs/2410.10813) to the distinction between retrieving and reading an update. It tests the information in the prompt. The separate analytics calendar path, user judgment of importance and generated answers remain unmeasured.

On the four-stage development replay, adding 32 inactive checklist records (64 stored dates) left 16 of 44 requested appearances in the opening prompt. Neither today's appointment nor an appointment later in the week could get past the sample limit. A [partial date index](https://www.sqlite.org/partialindex.html) restricted to active, scheduled or asserted slots other than episodes restored all 44. Every one of the 16 paired prompts matched its quiet counterpart at each of five history sizes. The longest brief used 811 UTF-16 units. There were zero incorrect or withdrawn entries in either run. Active, unrelated appointments can still compete for the limited space.

### Can invitations displace a live appointment?

Run the same command with `--invitations`, then with `--schedule`. Each version adds 0, 24, 32, 60 or 64 invitations. In the first version half are declined and half cancelled. Their stored date slots are still active. The reader checks the original and can replace each such slot with another from the same range, up to the original global limit of 120. The second version uses the calendar provider pattern. DuckDB holds the organizer's schedule. Only each matching SQLite document records that the owner declined. Both stores are isolated, use fictional data and feed the ordinary agent context reader.

| With 64 invitations     | Live appointments selected, out of 14 | Requested appearances, out of 44 | Prompts unchanged, out of 16 |
| ----------------------- | ------------------------------------: | -------------------------------: | ---------------------------: |
| Document dates          |                                0 → 14 |                          16 → 44 |                       0 → 16 |
| Schedule plus documents |                                8 → 14 |                          32 → 44 |                       4 → 16 |

The two-store reader had spent its later queries on part of the first page again. It now continues from the last time and ID if it has already covered the next time range. It keeps named alternatives together when they fit, then favors [different uncovered aspects](https://www.dcs.gla.ac.uk/~craigm/publications/santos2015ftir.pdf) such as local days and start times. The same 24 keys and 12 KiB limit applies. Every candidate still needs a current, matching original. Both versions kept the eight requested schedule changes, with zero incorrect or withdrawn entries after the change. At all five sizes every updated prompt matched the quiet prompt for that stage. These are development checks of what reached the model. An appointment beyond the sampled ranges can still be absent.

## Does the date select the right booking?

Run `node --import tsx evals/brain-life/awareness/occurrences.mts`. Three series each contain five appointments with identical titles and one missing day. Each date gets one question each in English, French and German, and one by ISO date. The examples cover London and New York weeks with clock changes, and a morning in Tokyo that belongs to the previous UTC date. Each question receives an independent view. The test also reverses insertion order.

The ordinary gateway reader chooses highlights and opens eligible originals. The experiment checks every marked body and its delivered revision against the source. Of 60 questions with an appointment, `hit` counts openings containing the named occurrence and `only` requires that it is the sole original. The other 12 questions have no such appointment. Count every extra opened date and how often another day was opened for a missing date. A visible link alone is never an opening. The model, network and dispatch deadline are outside this check.

This adapts [CheckList](https://aclanthology.org/2020.acl-main.442/) to a change of day and a change of language. These are correlated variations of three examples. On the first development replay the previous selector supplied 36 of 60 requested occurrences and 180 other dates across all 72 prompts. The date-aware version supplied all 60 and no other dates. This tests the path with an exact title and a single clear date. Informal names, relative expressions and multi-day requests can use ordinary ranking.

## Can a shorter brief preserve what matters?

`node --import tsx evals/brain-life/awareness/omissions.mts` replays an
omission experiment on the actual rendered rows. The omissions affect
only an offline copy. No record, link or stored memory is deleted.
[MemoWM](https://arxiv.org/abs/2610.10778) motivates measuring what the
agent loses when information is removed. [What to Keep, What to Forget](https://arxiv.org/abs/2607.08032)
motivates charging for retained context. Our experiment asks a narrower
question about the availability of evidence in the first context.
It uses neither a learned simulation of the user nor a model judge.
[Top-k Retrieval Leaves Memory Value Undetermined](https://arxiv.org/abs/2611.03289)
explains why seeing earlier retrievals alone may fail to identify a
memory's contribution. We use exact Shapley values over row subsets,
related to the interventions on injected rules in [Dual-Grained Agent Memory](https://arxiv.org/abs/2608.23268).

### Decision before scoring

Use the original 42 views for development. Keep the later 32 crowded
views (30 with positive targets) for transfer. For each request enumerate every subset of its
highlights, including the empty set (at most 64 choices). Keep the
overview and regenerate the directory with the actual remaining wiki
links. Count the resulting bytes even when removing a highlight brings
a longer page title or a directory header back. Retain intact rows and
their references. Retain and renumber a timing relationship only if both
endpoints remain. Verify the original text and its grade before counting
the subsets. In a separate check, freeze the highlights before revealing
the 40 passive questions and compare them with the question-aware
highlights, keeping the original matched directory fixed in both. A
multi-document answer requires every part.

Fit a small model to predict what fraction of a question or priority
list a row would support. Average the loss of removing the row over all
orders of removing its companions. With multiple necessary pieces, each
gets some credit. Fit only on earlier priority lists. Charge the first
example at a moment before learning from that moment. Keep the fitted
rule fixed for the later views. Use only row order, horizon, type, length,
relation to other entries and matches to a question if already known.
No names, titles, topics, references or calendar dates enter the model.
Check a fixed prefix cut, a rule protecting matches and obligations,
and the fitted rule against the full brief. Also report the smallest
faithful selection with knowledge of the targets. That bound is
unavailable to a real agent.

Require **no** additional lost priority facts or unavailable answer parts
on the later views, with or without the question, no broken relations
or unsupported rows, and at least 10% fewer bytes beyond the stable
overview on both the later native and the later question-aware comparisons. Check
the effects on passive awareness even for a rule intended only for
direct questions. These are small, related histories and the questions
reuse their situations. Any production change would also need fresh
stories, checks on complete opened originals and an owner-chat trial.

### Replay results

Each cell gives supported parts and total UTF-8 bytes, excluding the
stable overview. Training used the first 42 views, with a ridge penalty
of one, a 24-row warmup and a 0.10 cutoff for predicted share of the
answer. Those choices were fixed before running the comparison. We
hold all requests at the same instant out together. The last three
columns use the frozen fit. Two of the 32 later views have no target.
Blank and direct are the same 20 additional questions in that later week.
Only these two columns hold the directory fixed. The all-40 summaries
in the output also cover development situations and are descriptive.

| Selection       | Development (111) | Crowded (57) |  Blank (32) | Direct (32) |
| --------------- | ----------------: | -----------: | ----------: | ----------: |
| original        |      111 / 35,984 |  57 / 33,427 | 15 / 25,110 | 32 / 19,773 |
| prefix          |       99 / 32,887 |  49 / 29,438 | 10 / 18,797 | 27 / 18,110 |
| protected       |       90 / 31,006 |  53 / 31,942 | 10 / 19,746 | 31 / 19,633 |
| adaptive        |      111 / 35,984 |  57 / 32,719 | 13 / 21,915 | 32 / 19,773 |
| learned         |      111 / 35,984 |  57 / 32,719 | 13 / 21,915 | 32 / 19,773 |
| protectedOracle |      111 / 33,680 |  57 / 32,465 | 15 / 20,315 | 32 / 19,773 |
| oracle          |      111 / 33,050 |  57 / 25,257 |  15 / 8,737 | 32 / 14,327 |

The prefix keeps two entries per horizon. The protected rule keeps
the first of each, tasks, timing pairs, linked or similar items and
question matches. Adaptive uses those protections except first place.
Learned retains first place as well. Both fitted rules preserve extra
items on predicted usefulness. No protected or learned cut applies if
it saves no bytes. Both oracle rows know the targets. The unrestricted
oracle keeps all available answer parts and all timing relationships.
The protected oracle must also preserve the protected set.

The 42 and 32 views produced 606 and 824 subsets. The two matched arms
of the 40-question series produced 1,639 and 743. On crowded views the
learned policy kept every target but saved only 708 bytes (2.1%).
Reinstating page names in the directory cost 160 bytes across four views.
Even the protected oracle could save only 2.9% there and nothing in
the later direct comparison. More worryingly, the learned cut before
the question dropped two of the 15 available parts in that week. The
shorter policy missed the bar. The agent keeps the current brief.

The [companion study](COMPANIONS.md) asks the converse. Could spending
the same space on a different combination of facts prepare the agent for
more questions before it knows which one the owner will ask?

## Which week contains the appointment?

Run `node --import tsx evals/brain-life/awareness/boundaries.mts`.
The earlier 72 probes all fell within one week. Keep another booking
with the identical title in this week. Ask about tomorrow on Sunday,
yesterday on Monday, or another week using an ISO date. Eight calendars
include both daylight saving transitions, a year boundary and local
dates either side of UTC. Vary the booking between a single meeting,
a date-only entry, a busy day, two times, no meeting, a cancellation,
an excluded source and a subsequent move. Reverse insertion order as a
separate regression check. These are correlated probes. Never use
the expected day to select a source or to prepare a citation.

Use the production reader, document port and prompt packet. Verify
each delivered source version and the entire original in the actual
opening section. `only` requires **all** matching bookings and no extra
originals. A link alone is insufficient. Count every wrong opening and
each negative query with at least one. There is no model or tool use.

| Selection                                        | All and only correct / 56 | Wrong openings | Unwanted on negative queries / 56 | Largest section |
| ------------------------------------------------ | ------------------------: | -------------: | --------------------------------: | --------------: |
| Week only                                        |                         0 |            126 |                                56 |             576 |
| Keep the requested day as a veto only            |                         0 |              0 |                                 0 |             438 |
| Reserve part of the existing sample for the date |                        56 |              0 |                                 0 |             704 |

The shorter prompt in the second row left every answer for the search
tools. The final row requested 70 original checks and kept every section
within 1,350 UTF-16 units. The first two rows were measured with the
same inputs before changing selection. The veto row only removed the
week boundary in `bookingDay`. The last row kept 60/60 earlier positive
and 12/12 earlier absent queries correct. Separate scripted gateway
coverage exercises a previously cited booking, the second calendar store,
29 declined invitations, a new session and its stored citation.
Busy days, partial titles and comparisons can still require a deliberate
calendar search. Inspired by the temporal questions in
[LongMemEval](https://arxiv.org/abs/2410.10813) and the controlled
variations in [CheckList](https://aclanthology.org/2020.acl-main.442/).
