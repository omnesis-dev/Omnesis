# Historical upgrade compatibility

`.github/workflows/upgrade-compatibility.yml` runs once daily on main and on
manual dispatch for any branch. It checks an immutable candidate against actual
historical release code, with isolated dependencies, gateways and state. It
never publishes packages or tags and never reads an installed configuration.

## Cohort and evidence

The coverage floor is `v0.7.0`. Each minor line contributes its first stable
release and its newest stable patch, deduplicated and sorted by numeric version.
For example, `v0.7.0`, `v0.7.8`, `v0.8.0` and `v0.8.1` are four independent
jobs. Intermediate patches remain covered by their ordinary regression tests;
this is a representative historical cohort, not every patch ever published.
New minor lines join automatically when their stable tags appear.

A maintenance release tests versions no higher than its candidate version. A
main run refuses when main's product version is behind a published release;
record that release with `release -- sync-main` before qualification, rather
than silently omitting it. A tag pointing to the candidate commit itself is
excluded: running the same binary against itself proves no historical upgrade.
An empty cohort is a failure.

The planner records the candidate SHA and every tag's peeled commit SHA once.
Matrix jobs check out those commits, install each checkout's own lockfile, and
verify clean, unchanged checkouts before and after testing. They do not relabel
candidate code as an older version. Each baseline job has its own timeout and
failure result; one failure does not cancel the other baselines.

## What the journeys prove

| Journey                  | Evidence                                                                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stored-state upgrade     | Released CRUD functions create real old schemas and fictional data; candidate code migrates the same files. Both plaintext and encrypted SQLite are checked.                                                                                                            |
| Preserved state          | Documents and identities, permanent document deletions, source membership, cursor/epoch records, notes, people, access levels, grants and credentials retain their historical values and authority. Revoked authority stays revoked.                                    |
| Other persisted state    | Historical analytics records remain readable and update in place. Indexer and per-source sync settings retain their configured values.                                                                                                                                  |
| Migration convergence    | Upgraded schema matches a fresh candidate schema; integrity and foreign keys hold; another open is idempotent. New writes preserve existing document identity and cursor continuity.                                                                                    |
| Gateway upgraded first   | A historical collector's actual HTTP, WebSocket and sync engine code continues against a candidate gateway, using its existing device credential and source cursor.                                                                                                     |
| Running peers            | A second historical collector remains alive beside the other peer, observes gateway shutdown, reconnects automatically, and retains its identity and documents beside upgraded peers.                                                                                   |
| Source settings          | The upgraded gateway lists the settings of each historical collector's source from the description that release sends, and saves a change to one of Omnesis's own settings for a connected and a disconnected collector; the historical collector then syncs as before. |
| Collector upgraded first | The candidate collector's actual clients and sync engine operate against the historical gateway. The fixture substitutes only an external source's upstream data.                                                                                                       |
| Existing MCP connections | Historical OAuth registration and authorization, actual client SDK reads, restricted-source denial, Notes denial and refresh credentials continue across gateway replacement.                                                                                           |
| Browser capture          | Each release's actual extension push modules retain credentials and queue state, send documents and visit rows, update existing content and preserve the web-only grant boundary.                                                                                       |

The wire journey registers iOS and Android credentials with and without the watch
approval capability on each historical gateway. Both claim and confirm a diagnostic,
leave another queued, claim that same backlog after gateway replacement, and receive
a fresh diagnostic. The test also reads status, Access and Answer approvals with the
same credentials. The watch compatibility workflow runs the released portal editor
against a synthetic candidate gateway. Renaming a level preserves the grant. Adding
Notes either keeps Watches or returns a conflict without changing the saved level.

The state probe's stored cursor sentinel proves persistence and generic
continuation; it does not prove every provider understands every historical
provider-specific cursor. Provider bootstrap/incremental/snapshot tests and
source-contract E2E remain necessary. The permanent-deletion probe replays the
original item key; a provider that changes external IDs also needs suppression
tests against its released identity formats. Inference is never used by these probes.

These Node journeys do not execute whole iOS/Android apps, physical devices,
Chrome's full UI, or installed OpenClaw/Hermes hosts. Their protocol and pure
logic tests, native lanes, browser E2E and host integration tests remain separate
release evidence. Capability fallbacks must still be reviewed for new native
surfaces. A green historical cohort complements the full validation suite and
installer lanes; it does not replace them or establish universal version
compatibility.

## Running and qualifying

```sh
gh workflow run upgrade-compatibility.yml --ref release/0.9
```

The workflow has no reduced-cohort input. Read the run's `head_sha`: if the
branch advanced before dispatch, that run qualifies the new tip, not the SHA you
previously reviewed. A candidate fix, version commit, merge or rebase requires
new evidence on its resulting commit.

For local investigation, install real locked dependencies in separate clean
baseline and candidate checkouts, and use the host's normal E2E admission:

```sh
node scripts/upgrade-compat/run.mjs \
  --baseline-checkout /tmp/upgrade-baseline \
  --candidate-checkout /tmp/upgrade-candidate \
  --baseline-tag v0.8.1 --baseline-sha <baseline-commit-sha> \
  --candidate-sha <candidate-commit-sha> --output /tmp/upgrade-results
```

The output directory must be new or empty and outside both checkouts. It holds
fictional test state and diagnostics. CI uploads only allowlisted summary
reports, never database files, raw process logs, credentials or actor inputs.
Production Omnesis domains are blocked for both runtimes, and test runtime mode
and isolated configuration are explicit. Failed runs retain private scratch
for diagnosis; remove only a run's owned scratch after its processes have ended.

`release -- tag` and the tag-triggered release workflow both require a passing
historical run on the exact release SHA. They read the latest eligible run and
its exact attempt's jobs. Every currently selected baseline tag and SHA must
have a unique successful job, alongside successful cohort and verdict jobs.
New baseline tags or moved tags invalidate stale cohort evidence. Missing,
failed, cancelled, partial and unreadable evidence is a refusal; the installer
and schema override flags cannot skip this gate.

## Watch delivery across plugin versions

`.github/workflows/watch-plugin-compat.yml` runs on changes to watch delivery
and the adapters, and on manual dispatch. It uses the same historical cohort
and separate lockfiles. Each released gateway sends commands to the candidate
plugins and each candidate gateway sends them to the released plugins.

OpenClaw and Hermes run their actual adapters against inert host fixtures.
The checks cover preparation, commit, duplicate delivery, protocol 3 and 4,
workflow bindings and completion reports when authority is available or
missing. Starting with v0.9.0, the Claude Code watch plugin also parses the
MCP tool response, takes a ticket and reads a firing twice over the gateway's
event stream. Only one prompt should be queued. The stream uses an in-memory
database and an in-process request transport. No model or external agent
account is used.

To repeat a pairing, install each checkout's dependencies separately and run
this from the candidate checkout.

```sh
node --import tsx scripts/ci/watch-plugin-compat/run.mjs \
  /tmp/upgrade-baseline v0.8.1 "$(git rev-parse 'v0.8.1^{commit}')"
```

## Downgrades

These are forward-upgrade tests. A structurally readable SQLite file does not
establish semantic downgrade safety: an old gateway cannot enforce authority
restrictions or understand state introduced by newer code. The probe reports
structural hazards for historical table/column/write shapes; it does not bless
reopening upgraded state with an old binary.

Prefer a forward fix. If reverting is necessary, stop the components and restore
a coherent pre-upgrade backup using the documented recovery procedure. Backup
is opt-in (`omnesis update --backup`), not an implicit safety net. Mobile pending
upload formats and local schemas also evolve; a gateway backup does not restore
an app's pending uploads. Record those risks in the candidate audit separately.

## HTTP compatibility on a pull request

Run `node scripts/release/released-http.mjs guard` from the repository root.
The Linux Node job runs this check even on an affected-only PR. On the PR merge
checkout it also compares the records with the first parent, so updating an
old fixture alongside a breaking change cannot silently redefine history.

The release ledger in `scripts/release/released-http.json` starts with v0.7.0.
It includes every stable patch recorded since the floor. Each entry names its
parent and records only the declarations that changed. The initial entries
were extracted from the source of the actual tags. The separate historical
workflow re-extracts the cohort's declarations directly from the checked-out
tags. To verify one locally, run
`node scripts/release/released-http.mjs verify-tag v0.9.0 /path/to/clean-tag-checkout`.
This reads source as data and runs no code from the tag.

The declaration check compares each candidate against releases through its
own version. It rejects a missing declared method and path, a changed direct
scope guard, loss or narrowing of recognized top-level JSON body and query
fields, new required inputs, and missing response keys common to explicit
success objects. For example, making an optional request field required breaks
an old caller, while adding an optional field preserves its request. Keep the
old spelling, translate at the boundary or retain the old route alongside a
new version. The failure identifies the releases and the affected declaration.
The narrowly enumerated historical differences in `http-history.mjs` include
the former experimental SDP calling protocol and several refactors that moved
fields into service code. Each is bounded by release and exact difference.
A guard may be replaced by one that accepts every caller it accepted, under the
same conditions, plus others: `widerScopes` in the same file lists those
replacements, in one direction only. Prove the claim with a guard test before
adding one.

The extractor follows direct `app.get/post/put/patch/delete` registrations,
literal loop aliases and simple named Zod object validators. It cannot prove
that a router was mounted at runtime, trace arbitrary spreads, computed
responses, nested fields, refinements, values or message ordering. A change
to the code behind an unchanged declaration can still break a client. The
v0.7 dynamic OAuth metadata aliases are outside the extracted set. Keep
behavioral tests for computed responses, status codes, authorization and
feature-dependent behavior. A refactor that hides an existing declaration
may need a more capable extractor and a regression test.

### Adding a shared API or a new client

1. Preserve requests from shipped clients. In the gateway's HTTP tests, send
   the actual old request to a mounted handler. Assert status, required fields
   and their types, including denied access when relevant. The released-client
   tests cover health, identity, document ingestion and existence, and search.
2. Use one fixture produced by the gateway contract for all consumers. The
   sync-status page is the reference. The gateway test uses the live registry,
   and the portal, iOS, Android and Mac tests consume the same page through
   their production code. Run `npm run wire-fixtures` when its definition
   changes. Never use a regenerated fixture to drop an old behavior.
3. Add the consumer test and fixture destination for a new platform, extend
   the drift checks and cache inputs, and add a failing planner test that
   requires its CI job for shared HTTP changes. The current planner selects
   portal, iOS, Android and Mac checks for shared gateway HTTP files. A new
   feature need not have a UI on every platform. Clients that use it must
   tolerate older gateways and absent capabilities.
4. Check both mixed-version directions for a change in negotiation or
   behavior. Keep the historical runtime suite as the evidence for real
   binaries and stored-state upgrades. Static extraction cannot replace it.
