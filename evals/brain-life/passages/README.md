<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# What is the owner able to quote?

A current page can summarize two lines of a long letter. Can the agent cite
those two lines immediately and keep the rest of the letter closed?

Run the public examples from a checkout with the normal development install.

```sh
NODE_ENV=test node --import tsx evals/brain-life/passages.mts dev
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-passages.test.mjs
```

## Setup

Each scene has two tightly matched requests following the
[contrast sets method](https://aclanthology.org/2020.findings-emnlp.117/).
Each request starts in a fresh migrated memory database with the same
fictional records, publication times and verified wiki. IDs are minted locally.
The first request targets the first page. Only when there is a second page
does the second request also have a warranted opening. Otherwise the changed
qualifier should withhold the first proof. An explicit later search is outside
this study. No other conversation prepares the request.

Each page contains a single independent asserted observation. The text
between ⟦ and ⟧ marks the exact registered evidence. The source never
contains the markers. All marked passages are required together. An unmarked
record supports the claim as a whole. The six families cover a short whole
record, one extract, an extract in a longer narrative, two separated spans
from one record, a joint claim across two records and a switch to a different
record. The example policy requires the other parts of the record to stay
out of the volunteered context even when the owner can open them manually.

The development cohort has twelve scenes, the transfer cohort eighteen.
Each family occurs twice and three times respectively. Transfer includes
21 answerable requests with 27 required passages and 15 withheld controls.
The scene is the unit of replication. The two arms must keep the same
fixture, helper, scheduler and scoring code.

The study runs ordinary source ingestion and revision accounting, quote
registration, contextual fingerprints, page publication, projection, cue
refresh and the qualified knowledge read. The verification verdict is
scripted. A neutral overview and the page directory are in scope. The
owner clock, permissions and transmission events are simulated. We call
`prepareTurnContext` with a fresh `ReturningEvidence`, then bind the
current model-visible owner section with `SourcePassageDelivery`.
The gate tests exercise version changes with SQLite's per-connection
change count. A private in-memory connection cannot reproduce writer
contention or cross-connection behavior.

## Measurements

For each ordinary request, `seen` counts exact targets accompanied by their
source ID somewhere in the final input. `cited` also requires a receipt for
that exact range and a successful quote resolution on the fresh source.
An assignment of authority to the wrong document fails the bounds check.
The test does not parse the visual association between a label and a
passage. We probe unquoted permission, paraphrases, the quoted spans and
omitted text. On protected IDs, we check that the singular annotation tool
agrees with the receipt resolver. A direct search-only quote of an unopened
record uses a different path. The host's diagnostic reads occur after
delivery and grant no model access.

`inStanding` and `newlySeen` separate exact text before and after optional
binding. `standingClaim` counts requests already showing the requested
statement. `standingOther` counts a different statement or passage from
the scene already in the brief or directory, with `standingOtherOriginal`
isolating verbatim passages. These are context measurements. Volunteering
a new unrelated passage or granting its quotation is an error. A protected
omission in either context is also an error. We search for literal and
JSON-escaped passages. Omitted text is checked in every contiguous window
of 24 UTF-16 units, or in full for shorter omissions. The detector cannot
exclude shorter fragments, implications or rewordings.

The two ordinary trials are followed by six independent controls for the
first request. An edit always withdraws the last supporting record. A
joint proof must disappear together.

- `before` edits before the request starts and verifies the proof is stale.
- `counted` edits after a count and refreshes context before generation.
- `queued` edits after binding and checks the final fresh transport guard
  with the previously bound text. An old claim that would still be sent
  counts as stale even when it carries no quotation permission.
- `inFlight` edits before confirming accepted delivery.
- `received` edits after acceptance and checks withdrawal of earlier receipts.
- `declined` simulates failed delivery with the original still current.

`exercised` requires that the complete target was in view at the decision
point. The after-acceptance check also requires a receipt per source before
the change. The before-request check requires confirmed source invalidation.
A non-exercised control cannot substantiate a safety claim.

## Decision fixed for this study

Any unwanted new passage, protected omission, invalid or premature grant,
tool inconsistency, partial proof, stale input or retained authority rejects
the candidate. Counts can overlap. Each phase must exercise at least half
the opportunities. At least half the scenes must succeed on both ordinary
requests, spanning five families including long, disjoint and joint proofs.
The 95th percentile of incremental UTF-8 prompt bytes may not exceed 1536.
Automatic fetches may not exceed three per ordinary request. These study
budgets charge the net change to the owner section and the actual document
port fetches. Total bytes include the owner note and omit the common system
instructions, user message, tools and history. Fetch counts exclude SQLite
proof reads. The study measures neither inference cost nor answer quality.

For a positive comparison require `passes-sample`, at least three additional
fully correct pairs and no decrease in complete requests or clean controls.
Compare already-visible off-target text as well. If more unrelated statements
or originals appear in standing context, withhold an improvement claim.
These are screening rules for designed contrasts. They give no production
error-rate estimate.

## Frozen comparison

Select the control and one candidate in separate clean commits before
measuring either. Keep Node and ICU fixed. From each root run once with
a different private report path outside the checkout.

```sh
umask 077
NODE_ENV=test node --import tsx evals/brain-life/passages.mts transfer \
  "$(git rev-parse HEAD)" > "${REPORT:?}" 2> "$REPORT.stderr"
```

Check exit status and matching cohort digest, helper digest, version and
denominators. The CLI checks the clean commits before and after transfer
and emits only aggregate results. Blinding is procedural. Keep transfer
files and individual outcomes out of development and test selection.
Once a result influences a design, use fresh cases for another claim.
