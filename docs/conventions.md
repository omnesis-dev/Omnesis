# Omnesis engineering conventions

This is the reference for the cross-cutting architectural patterns the codebase has settled on. Read it first when you are about to establish, or imitate, a repo-wide pattern.

When you establish a new cross-cutting pattern that future code should imitate, **add a row here in the same PR**. When you change a canonical-example file path (rename, split, move), update the row.

The doc has three layers:

1. **Patterns** — the _what_ and _why_ of each convention.
2. **Canonical examples** — for each pattern, the file future code should imitate.
3. **Enforcement** — what the toolchain catches automatically vs what review is relied on to catch.

---

## Layer 1 — Architectural patterns

### Gateway startup keeps one listener and explicit ownership

`packages/gateway/src/index.ts` qualifies the Node runtime before loading configuration
or the HTTPS bootstrap in `bootstrap.ts`; `runtime.ts` assembles
normal services only after the startup listener is open. `startup/manager.ts`
tracks fixed, sanitized phases without reading stores. The listener changes its
HTTP dispatcher and attaches WebSocket handling without rebinding the port or
proxying requests, so peer identity, TLS and session semantics stay intact.
Startup status is not API readiness: ordinary requests receive 503 until the
normal application is ready, and the startup page reloads the original URL.
Importing the runtime holds the main thread, and with it the listener, for the
whole of its graph's load and evaluation. In source mode a worker first loads
that graph without evaluating it (`startup/module-prewarm.ts`), so the import
finds every TypeScript transform cached; startup waits for it only up to a
deadline. Keep the runtime's module-level code cheap: it runs inside that one
synchronous import.

Blocking database/schema and graph preparation belongs to startup workers, which
must exit before ordinary readers/writers open those resources. Migration progress
reports committed operations, never inferred percentages or uncommitted work.
Independent scheduler pools start in bounded pairs after the writer; failed or
cancelled initialization awaits siblings before disposing their resources.
Keep the people-repair chain sequential and model new dependencies explicitly.

### Installation telemetry requires explicit production authority

The default installation census setting never grants network authority. Its
transport factory checks explicit runtime mode and independently vetoes test,
CI and synthetic runtimes. Direct source launches default to development;
installed launchers declare production. Test harnesses and container fixtures
must explicitly declare test mode and disable reporting, including when they
launch a production image or installed CLI. Telemetry-specific E2E may inject
only the isolated loopback test transport, never the production endpoint.

The census owns a dedicated random local secret and monthly HMAC identifier.
No gateway, account, pairing or source identity participates. Keep payload and
retention changes consistent with `TELEMETRY.md` and the independent ingestion
service; a new field is a new schema version, and the ingestion service must
accept it in production before a gateway that sends it is released. Never add product events or correlate rotation periods.

- Runtime policy: `packages/gateway/src/telemetry/policy.ts`
- Lifecycle: `packages/gateway/src/telemetry/service.ts`
- Independent ingestion: `packages/telemetry/src/`

### External approval integrations share canonical approval state

`privacy/approval-hook.ts` owns a generic review-and-decision protocol. Approval
adapters provide complete literal review text and an opaque decision context;
receivers never dispatch on approval kinds. Each adapter reads the existing
pending record and resolves through its canonical writer, with atomic guards
covering the exact reviewed authority. Do not create a second pending ledger or
make an integration implement a new UI when adding an approval kind. See
`docs/approval-hook.md` for the transport and adapter contract.

### A content pass reads one kind of file beside the ordinary sync

"Only pictures" and "only PDFs" are not resync modes that reset a cursor: each
is a row in `source_content_passes` with a position of its own. The collector
learns of it from the sync state it reads anyway, and runs it after its
ordinary pages under the same write epoch and lease. The gateway admits a
document from a pass only where nothing, or a weaker reading, is stored
(`data/content-pass-admission.ts`), so a pass can add and never remove.
Whether a source reads a content alone is declared by the source and announced
by the collector; a host that cannot gets a resync in place of the whole
source, and the pass completes with it; that one cannot be stopped, since the
source's own cursor was reset. Do not add a second path that re-reads
part of a source.

The same comparison protects every ordinary write: `metadata.contentState`
says how much of an item a document holds, and
`data/document-content-state.ts` keeps the fuller reading of an unchanged
item. Providers declare the state; none compares readings itself.

- Runner: `packages/collector/src/content-pass-runner.ts`
- Table and progress: `data/repositories/SourceContentPassRepository.ts`
- Offers and listing: `http/services/source-content-passes.ts`

### Nx selects logical work; host dispatchers admit physical work

Nx is the repository authority for workspace dependencies, affected projects,
task ordering and deterministic local cache hits. `scripts/nx/checks.mjs` adds
the behavioral edges a TypeScript import graph cannot see, including HTTP,
subprocess, fixture, E2E and native-client contracts. Its plan includes the
merge-base diff and all staged, unstaged, untracked, deleted and renamed paths.

Task commands keep the existing queue boundary. A cache miss enters the
matching shared-host or native lane, while a cache hit does not reserve a host. Queued
commands carry a tree fingerprint and reject evidence if their checkout changed
after planning. Stateful E2E and native work is not cached. Full main CI always
bypasses test-result caches and checks out one pinned requested revision across
every lane.

- Canonical plan and runner: `scripts/nx/checks.mjs`
- Behavioral boundaries: `scripts/nx/bundles.mjs`
- Workspace target inference: `scripts/nx/project-plugin.mjs`
- Dirty-tree identity: `scripts/nx/tree-state.mjs`

### Storage pressure and retention have separate authority

`storage/runtime.ts` composes independent capacity, accounting and retention
jobs. Capacity refresh is realtime infrastructure, so pausing background work
cannot silently expire ingestion's admission lease. Logical corpus accounting
runs on read workers and never delays capacity probes. Physical footprint,
SQLite page allocation and logical source payload are separate measurements;
never add them together or promise a logical deletion shrinks a database file.

Capacity limits only pause growth. Deletion requires an explicit source-and-cutoff trim request or a per-source
rolling-retention policy. Both feed the same bounded background deletion engine.
Durable jobs store one cursor per intent, not one queued task per document. The
writer revalidates source incarnation and document revisions before deletion and
commits cursor progress and a durable derived-store cleanup obligation with it.
Configuration stores user choices; source incarnations, policy bindings and job
progress belong in the database.
Rolling batches also carry a shared config-revision fence to the writer, so
a raw config edit can revoke work still waiting in its queue. Index cleanup
uses the owning worker's bounded document-purge protocol; an
incomplete purge must not acknowledge the obligation. Privacy invalidation and
reclamation remain runnable while growth is paused.

- Composition: `packages/gateway/src/storage/runtime.ts`
- Deletion authority: `packages/gateway/src/storage/retention.ts`
- Atomic deletion: `packages/gateway/src/storage/retention-store.ts`
- Index coordination: `packages/gateway/src/indexer/index-write-gate.ts`

### Forgetting a device retires its sync authority

The forget preview lists each source's deletion scope and a fingerprint of its
stable ownership, membership, retained origins and credential authority. The
writer revalidates that fingerprint in the same transaction that revokes access,
retires membership and records cleanup obligations. Ordinary sync progress must
not make a reviewed choice stale.

Keeping history preserves stream keys and a minimal forgotten-device provenance
record behind existing foreign keys. Archived origins have no active membership,
repairable identity, credentials or sync-health duties. A source with no active
host remains historical until a new device explicitly takes it on. Deletion uses
the existing durable source or partition cleanup journal, and preserves other
devices' contributions and previously retained history. Delayed error reports
must revalidate the reporting device's authority on the writer.

- Retirement and impact: `packages/gateway/src/data/repositories/DeviceRetirementRepository.ts`
- Orchestration and operational filtering: `packages/gateway/src/http/services/SourceService.ts`

### `defineSource()` over `class … implements Source`

Source providers expose a `defineSource<Cursor>({...})` factory call rather than implementing a `Source` interface — there is no such interface; structural typing on the descriptor object is the contract. Compact providers (Things, Browser History) live in a single `index.ts`; larger providers (Apple, Google) compose sub-modules behind the descriptor.

Sibling sources that share an account but use distinct credential kinds may
override `authType`, `credentials`, `authenticate`, and `cleanupCredentials`
on their `ProviderSourceEntry`. The collector resolves each override before
constructing its descriptor; omitted fields inherit the provider default.
`createContext` stays account-scoped and must not eagerly load one sibling's
secret when another sibling uses a different connection.

- Helper: `packages/source-sdk/src/define-source.ts`

### External source filters read the source version and the record's own details

A source filter narrows what an access level's external agents (Answer and
Direct) can read of one account: share only what matches, or hide what
matches. Everything it decides comes from three things the gateway already
stores, and nothing is kept per record for filtering.

**The source version on every record.** Each source declares an
`outputRevision` that starts at 1 and only goes up. The collector sends it on
every sync page, and the gateway stores it on each record it writes
(`documents.source_version`) as the larger of the stored and incoming
version, so an older host never lowers it. A record stored before versions
were recorded reads 0. A page that brings a record back unchanged still
stamps the new version on it.

**Filterable fields in the document-event profile.** A source marks a field
of its `documentEventProfile` as filterable with `filter`
(`DocumentFieldFilterSpec`: a `membership` or `tree` capability, the
`minVersion` from which its records carry the field, a `global` or `device`
scope, and the picker's nouns), and says how its people are matched with
`personFilter`. Watch reads the same profile and ignores both keys. The field
holds the source's own ids, never display names, so a rename changes nothing
in a saved filter. On a `string-array` field `[]` means "belongs to nothing"
and an absent field means "not known"; the check depends on that difference.
A capability is a way of matching the gateway knows; a source chooses one and
brings no matching logic of its own. `access/filter-fields.ts` is the only
place the gateway interprets these declarations.

**Per-account lists.** The names, the tree of folders and the members of
chats live in a list per account and field, which a source produces with
`withFilterLists` and its host publishes as part of an ordinary sync cycle:
after the cycle's first committed page, and again after its last for a list
that is only whole then. The host compares the list's digest with the one the
gateway reports and sends it only when it changed. A list describes what
exists in the account, never which record belongs to what, so its cost grows
with the number of labels or folders. The gateway switches to a list only
once every page of it has arrived. A source may declare membership ids
that identify the same item with `equivalentTo`, retaining each original id.
The picker offers one entry and a new selection stores every related ref
explicitly. This is presentation and authoring metadata: existing saved refs
never expand when a list or identity mapping changes, and enforcement keeps
matching their exact ids. Group counts are the union of their records.

**One check.** `access/filter-sql.ts` compiles a saved filter into a verdict
per record: readable, hidden by an item, not included, too old (the record's
version is below a field's `minVersion`) or detail unknown. A record is
readable exactly when its verdict is readable, and a record that is too old or
lacks a detail stays hidden under any filter. A tree entry covers everything
beneath it through the list, and an item the list does not hold is unknown.
An attachment is decided through the record it was attached to. The same
compiler runs against the corpus and against the copy of the filterable
details kept in the search index database (`indexer/filter-copy.ts`). Its
statements call SQL functions that read people in every stored form; register
them with `registerFilterSqlFunctions` on any connection that runs them.
The encoded people-reader specification carries a semantic revision; bump it
and invalidate projection headers through a keyed migration when identifier
reading changes, so existing rows and index copies cannot preserve older
matching rules.

- A single read (fetch, URL lookup) and the owner's "who can read this
  document" page call `decideDocumentAccess` (`access/filter-decision.ts`), so
  the explanation and the real read cannot disagree.
- Set reads use `documentAccessInclusionSql`, built from the same verdict.
- Filtered search generates candidates on the index copy, on a search worker
  only (`FilteredSearchUnavailableError` otherwise), then rechecks the result
  ids against the corpus with `filterReadableDocumentIds` before facets and
  counts. A stale copy can therefore under-return for a moment and never leak.
  The Answer read set is rechecked the same way.
- People, trail and temporal tools are absent for a restricted grant, and
  analytics of a filtered account is excluded (`access/permitted-sources.ts`).

Answer tasks persist their authorization and the cumulative set of documents
every prompt and tool read, including inherited history
(`privacy/answer-scope.ts`). Each later model stage and the final release
recheck that set against the filters as they stand then, and a document that
is no longer readable stops the answer. A read set that cannot be fully
accounted for (a read outside the observed ports, or more than
`MAX_ANSWER_SCOPE_DOCUMENTS`) is never released either. Filtered Direct
captures each call's read set and runs the same check before returning.

**Identifiers.** A typed or picked phone number, address or domain takes its
spelling from `canonicalFilterIdentifier` (`@omnesis/core`), which uses the
same phone library as people resolution. Clients send typed text to the
gateway to be read; they keep no parser of their own.

**Whole-account reads.** Counts per field and per item, the preview of a
draft filter and the count of records that cannot be placed are read from the
filter rows `access/filter-values.ts` keeps for every record: one indexed row
per id or people-key a record carries, written in the transaction that stores
the record, so a count costs the records it matches rather than the account.
Those rows are ordered by value, so a record's few rows belong on as many
pages far apart in a large table, and a write pays for every page it touches;
they are written to a level of a few pages, which the write that fills it
moves into the next, and moved up through levels about ten times larger
each, in value order and in bulk, by a bounded background step; records are
numbered by their rowid so nothing else is inserted at a random place.
A statement over many records under a share-only filter is narrowed by the
same rows before the check reads any record. The rows are never the answer
to whether a record is readable, and an account whose rows are not ready (an
upgrade's or a changed declaration's background pass, or a record changed
outside a sync page and still queued) is read record by record instead. These
reads run on the IO worker, in the background, and are cached under a stamp
that changes whenever anything they read may have changed; a request that
finds no cached value answers `pending` and the client asks again after
`retryAfterMs`.

**Records too old for a field.** A new filter entry on a field is accepted
only while the field is `ready` (`access/filter-readiness.ts`): every cursor
row that feeds the account has completed a full read at a version of at least
the field's `minVersion`, and the field's list has arrived. A full read is a
sync that starts with no cursor and ends with the source having read
everything; a source that imports its history over several cycles says when
with `fullReadComplete`. Entries already saved stay whatever the field's
state; records they cannot decide are hidden and counted. The only remedy for
old records is an ordinary resync in place, which keeps record ids and
individual deletions and re-reads the source at its usual pace. No source has
a filter-only pass.

Served rules give clients that predate filters a conservative `sources`
boundary and carry the real one in `scopeSources`, so an older client can
narrow a filtered level but never widen it, and an older gateway denies a
filtered source.

- Contract: `packages/types/src/source-filters.ts`
- Declarations: `DocumentFieldFilterSpec` and `PersonFilterSpec` on the
  profile (`packages/source-sdk/src/structured-source.ts`)
- Lists: `packages/source-sdk/src/filter-lists.ts`,
  `packages/collector/src/filter-list-publisher.ts`
- Check: `packages/gateway/src/access/filter-sql.ts`, `filter-decision.ts`
- Readiness and editor reads: `access/filter-readiness.ts`,
  `access/source-filter-editor.ts`
- Index copy: `packages/gateway/src/indexer/filter-copy.ts`

### Voice is a media lease on the canonical agent

The speech frontend delegates substantive work to `AgentService.openVoiceSession`.
That facade submits through the ordinary durable conversation controls, using the
configured backend, prompt, tools, permissions, citations and token accounting.
Tool and citation UI consumes the existing agent event stream; speech captions are
an independent presentation, not another stored assistant answer. Only the normal
visible-history projection seeds the speech frontend. Ending media releases its
lease without canceling accepted work; explicit Stop and authority revocation
cancel only submissions owned by that lease.

Before a voice-origin turn starts a mutating tool, admission shares the
conversation controls' acceptance lock. Newer queued input stops the superseded
turn at that boundary; an operation already admitted retains its normal
cancellation semantics. Read-only work continues without a second execution
queue. Transcript deltas append only to an unstarted submission owned by the
voice lease; fragment IDs share that canonical receipt without consuming another
ordinary queue slot. Each append advances the admission revision checked before
mutations. Citation tools decorate the canonical answer, so speech preserves answer
text around citations while discarding preambles before further research.

On iOS, both app targets capture and play PCM audio with Apple's audio APIs and
stream it through `URLSessionWebSocketTask` to the gateway. The gateway owns the
provider connection and canonical agent delegation; neither iOS target links
WebRTC or third-party encryption. The lifecycle stream carries safe call status
and errors, not a second conversation protocol. Provider duration accounting
stays separate from the configured agent's token accounting.

The experimental `speech-to-speech` inference assignment selects the speech
provider independently from `agent`. Calls require experimental mode and the persisted `realtimeCalling` Lab opt-in,
which defaults off even with an existing assignment. The speech model capability
is offered only while that opt-in is effective. Unassigned means disabled;
merely configuring a backend never opts an operator into calls. Capability discovery and admission
share the assignment eligibility policy and enforce remote-inference consent and
credentials. Removing or changing that authority ends its existing media leases.

- Canonical agent facade: `packages/gateway/src/agent/voice-session.ts`
- Media lifecycle: `packages/gateway/src/realtime/live-service.ts`
- Delegation adapter: `packages/gateway/src/realtime/live-conversation.ts`

### Fresh local-source access evidence

Local source instances implement `probeReadAccess({ signal })` for collector health
checks. Providers own input selection and bounded discovery; shared collector code
dispatches the hook without source-name branches. Probes run in the daemon process,
fresh-open inputs read-only, and close handles without reading indexed content, copying
stores, syncing, or changing cursors. Providers may read bounded discovery metadata to
select current inputs, but never include that metadata in reports or logs. Cached input
rosters must not silently omit newly eligible inputs. Cached sync status and handles are not
current permission evidence. Missing inputs, discovery limits and deadlines remain
unverified. The collector bounds concurrency and retains timed-out in-flight ownership
until the probe settles, so repeated health requests cannot multiply stuck operations.
The SDK file helper uses asynchronous open/stat and main-thread close to avoid releasing
process-owned POSIX locks during an eager SQLite statement. It is not suitable unguarded
for readers holding transactions or iterators across awaits, or accessing the same inode
on other threads; those providers must coordinate probe and reader ownership.

- Contract: `packages/source-sdk/src/define-source.ts` (`SourceInstance.probeReadAccess`)
- Dispatch: `packages/collector/src/doctor-read-access.ts`

### Recovery belongs to the private SQLite copy

Local SQLite consumers that cannot read a locked store use
`openReadonlySqliteSnapshot` from core with their own driver's factory. The helper
copies present sidecars, refuses observed concurrent changes after bounded retries,
rejects external super-journal references, recovers only the owner-private copy,
then reopens it read-only. Its cleanup owns both handle and scratch directory.
Filesystem metadata checks detect ordinary races but are not an atomic-snapshot
guarantee; failed capture or recovery is unreadable input, never evidence of absence.
A capture the source kept changing out from under raises
`SqliteSnapshotChangedError`, which a consumer reports as a `transient` failure:
nothing is wrong with the store, no operator action would help, and the next
cycle is likely to win. Do not open the original writable or use immutable mode
to bypass journal recovery.

### One declaration for a source's settings

A source that needs something from the operator declares it once, as data,
with `config: config.object({...})`. Three things are derived from that one
statement: the form every client renders, the validator the host runs, and the
parsed type `create()` receives. Writing any of them out by hand means keeping
them in step by hand, and nothing checks that you have.

The division of labour is what makes the declaration work across a wire. A
constraint is data — a pattern, a range, a path that must exist and contain
something — so it survives serialisation and can be explained to an operator
before anything runs. A check that genuinely needs the host's filesystem is a
`check` hook that never leaves the host. And a path is resolved once, by the
host, before the value reaches the factory: a source that expands its own
paths is one forgotten call away from failing to open a path its own validator
just approved.

Scope is the part a general-purpose form library could not carry. A
source-scoped setting is shared by every device hosting the source; a
member-scoped one describes one host's local environment, and stays there.

- Helper: `packages/source-sdk/src/config-schema.ts`; the host's filesystem is
  `packages/source-sdk/src/path-probe-node.ts`

### Façade pattern for monolith splits

When a module crosses ~600 LOC or accumulates 5+ unrelated responsibilities, split it into focused collaborator classes / modules and keep the original file as a **thin façade** with unchanged public signatures. This preserves caller import edges (zero churn outside the module) while making each collaborator independently readable, testable, and reviewable.

The façade file's header doc must:

- Name each collaborator and what concern it owns.
- Restate that the public surface is unchanged.
- Point at the underlying modules for new contributions.

Files that follow this shape: `packages/gateway/src/analytics-db.ts`, `packages/gateway/src/scheduler/scheduler.ts`, the `admin` HTTP routes under `packages/gateway/src/http/routes/admin/`, `packages/providers/apple/src/provider.ts`, and `packages/collector/src/sync-engine.ts`.

### Subpath exports / multi-package boundary

`@omnesis/core` is bisected two ways. First, `exports` subpaths (`/protocol`, `/config`, `/sources`, …) let a consumer import a narrow slice. Second, `@omnesis/types`, `@omnesis/config`, and `@omnesis/source-sdk` are physically separate workspace packages, so providers don't pull the gateway-only surface, and the HTTP/WS client lives in `@omnesis/gateway-client`. Re-export shims in `@omnesis/core` still preserve the old import paths for back-compat.

Stall and diagnostic workers use `@omnesis/core/private-files` for canonical
private atomic writes and directory protection. Its transitive module graph
contains only Node built-ins and the platform filesystem bootstrap; importing
the broad Core barrel into these workers is prohibited by the worker graph test.

**New code should import from the narrowest package**, not `@omnesis/core`: branded IDs / document model / device + pagination from `@omnesis/types`; the zod config schema + `OmnesisConfig` + `*Settings` from `@omnesis/config`; `defineSource` / `Source` / `Provider` / `GatewayClient` + the source-descriptor surface from `@omnesis/source-sdk`; `HttpGatewayClient` / `GatewayWsClient` from `@omnesis/gateway-client`. Reserve `@omnesis/core` for genuinely cross-cutting helpers (`createLogger`, `computeContentHash`, the WS-envelope protocol, TOFU). When you add a type or helper, place it in the _smallest_ package that satisfies its consumers — don't default to `@omnesis/core`.

Re-export shims must use **explicit named re-exports** (`export { X } from …`), never `export *` — vite/vitest can't follow `export *` across workspace-package boundaries, so a `export *` shim type-checks but resolves to `undefined` at vitest runtime.

### A large library a shared module needs on one path loads on first use

Every worker thread is a separate V8 isolate that loads its own copy of each module its entry reaches, so a large library imported at the top of a widely shared module costs every worker its memory whether or not that worker calls it. The phone-number metadata in `people-utils`, the HTML converter, the mDNS browser, the date recognizer and its language detector, and the Anthropic SDK are each loaded by the one module that uses them, on the first call that needs them: through `lazyRequire` from `@omnesis/core` when the API is synchronous, through a dynamic `import()` when the caller is already asynchronous. No module a worker reaches imports the library statically, since that would load it in the worker anyway. The first call pays the load synchronously on the thread that makes it, tens of milliseconds for the largest of these, so a library whose first use is on the main thread while it serves loads through a dynamic `import()`. `packages/gateway/src/workers/worker-module-graph.test.ts` reads every gateway worker entry's static import graph and fails if one reaches a deferred library; a library added to its list follows the same rule.

### HTTPS trust during pairing

Pairing V4 carries an explicit TLS policy. A public HTTPS origin can use `system`, which requires HTTPS and normal platform WebPKI and hostname verification. A private gateway with its auto-generated self-signed certificate uses `pinned-leaf`; its SHA-256 fingerprint travels in the pairing QR and the native clients validate it on every connection. V1-V3 remain decodable for compatibility, with V3 interpreted as pinned-leaf trust. The collector and CLI consume a private gateway's certificate via `NODE_EXTRA_CA_CERTS`.

The issuer may emit system trust only for an exact configured HTTPS origin; never infer it from a caller-supplied URL. Current QR issuers request the gateway's `auto` policy: the installer's `OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN`, an exact `gateway.publicBaseUrl` origin, or a `gateway.pairingSystemTrustOrigins` entry emits system trust, while every other address retains the pinned-leaf compatibility path. The installer sets its origin only after `tailscale cert` succeeds and removes it when it hands TLS to mkcert or an operator-managed certificate. An omitted policy is treated as `auto`, so a caller that names none never pins a publicly trusted name. Native transport construction, the persisted trust mode, the iOS ATS policy, pinned-session plumbing, and the cert SAN list generated in `packages/gateway/src/tls.ts` must stay in sync.

### Following a certificate renewal

A client that pins the served leaf cannot follow a renewal, because the new certificate has a new key. Every client that pins applies one rule: when the host it connects to is a DNS name (not an IP literal, not `localhost`) and the served chain verifies under the platform's public roots for that exact name, it may switch from the pin to verifying the name. This holds both while the pin still matches and after it stopped matching. The switch persists `system` trust: iOS and Android rewrite the stored pairing, and the OpenClaw and Hermes integrations rewrite `tls` in `integration.json` to `{ "mode": "system" }`. That is the trust a fresh pairing to that origin receives, so it weakens nothing. An IP address, or a pin whose certificate is itself a CA, stays strictly pinned. `omnesis connect` applies the same rule up front, writing `system` trust for a publicly verified name and pinning only otherwise. The pinned shape of `tls` stays `{ caPem, leafFingerprintSha256 }` with no `mode` key, because older plugins rewrite the file on every OAuth rotation and are strict about its keys.

Clients report the result in their hello as `capabilities.tls.mode`. `@omnesis/core` `tls-device-trust.ts` derives which devices pin a certificate the gateway renews or already replaced. The device list, the portal and the doctor (`fleet.tls-pin-renewal`, `fleet.tls-pin-repair`) read that one verdict.

### Secret-store abstraction and wrapped secret files

Code that persists Omnesis root keys must go through `packages/core/src/secret-store.ts`, not direct `security`, `secret-tool`, Keychain, or libsecret calls. The abstraction deliberately stores named opaque strings only, never enumerates secrets, and reports whether the selected backend is OS-backed. `auto` resolves to macOS Keychain on Darwin and Linux Secret Service on Linux; the owner-only file backend exists only for explicit fallback/testing and must not be presented as equivalent security.

Code that persists local credential/token/auth-state files under the config tree should use `packages/core/src/secret-file.ts`. The helper keeps plaintext read compatibility, but writes a root-key-wrapped AES-GCM envelope when the install root key exists. Config-owned secrets that must be referenced from `omnesis.json` use `packages/core/src/config-secrets.ts` so the config carries a stable `config-secret:` reference instead of the value. `keyring init`, `keyring migrate`, and encrypted secret-file writes set a non-secret config marker; after that, writes fail closed if the root key is unavailable rather than creating or downgrading to plaintext. The associated data is the config-relative path by default; pass an explicit scope only for a logical secret that is not path-addressed. Do not add provider-local crypto wrappers or direct OS keyring reads.

Live random-access stores should use `packages/core/src/storage-keys.ts` for per-store data-encryption keys wrapped by the install root key. Gateway SQLite and index SQLite use `packages/gateway/src/sqlite-encryption.ts`; DuckDB attaches through the analytics connection pool; provider-owned stores such as WhatsApp read the named storage key and fail closed once live-storage encryption is required. Large generated artifacts, such as backups and exports, should use `packages/core/src/encrypted-artifact.ts`. It streams a root-key-wrapped binary AES-GCM envelope and leaves files plaintext when no install root key exists, preserving upgrade compatibility. Use it for generated output only; do not wrap live random-access SQLite, DuckDB, or vector index files with this format.

- A wrapped secret file is **read and rewritten**, never renamed or byte-copied to a new path. The file's config-relative path is its AEAD scope (associated data + key-derivation info), so a relocated envelope fails authentication and reads as though the secret had vanished.
- Canonical: `packages/core/src/secret-store.ts`
- Wrapped files: `packages/core/src/secret-file.ts`, `packages/core/src/config-secrets.ts`, `packages/core/src/storage-keys.ts`, `packages/core/src/encrypted-artifact.ts`
- Operator surface: `packages/cli/src/commands/keyring.ts`, `omnesis doctor` (CLI) and the portal's Debug → Doctor tab
- Host security posture collection: `packages/core/src/doctor/security.ts`, shared by both surfaces; unit paths it reads back come from `packages/core/src/service-paths.ts`

### Private temporary native-reader inputs

Native readers that need plaintext files use `createPrivateScratch()` from
`@omnesis/core`. Keep files owner-only and clean up only after all readers and
workers stop; a worker's parent owns scratch when cancellation terminates the
worker. Recovery removes only scratch owned by processes known to have exited,
never by age. This is bounded plaintext exposure, not secure erasure. Database
copies retain their required SQLite sidecars; source originals remain read-only.

- Shared helper: `packages/core/src/private-scratch.ts`
- SQLite snapshots: `packages/core/src/sqlite-snapshot.ts`
- Worker lifetime: `packages/providers/whatsapp/src/import/importer.ts`
- Storage inventory and limitations: `docs/collector-storage.md`

### Browser-openable search is a client presentation filter

Chrome notes and Find require strict gateway `experimentalEnabled()` (`OMNESIS_EXPERIMENTAL=1`), including discovery, owner approval and previously approved credentials. Synthetic mode alone does not enable them. Automatic capture and ordinary portal/mobile notes are unaffected.

Extension Find uses an independently owner-approved ordinary `read` credential;
page capture keeps `write:web` and note creation keeps `notes:create`. Filtering
search results by HTTP(S) `sourceUrl` does not narrow that read authority. Approval
must disclose search across indexed sources. Find uses direct retrieval unless the configured decision capability selects
read-only agent research. The gate receives query context, not corpus contents.
Agent research runs in an ephemeral single-turn session with a fixed retrieval
allowlist and a grounded `present_browser_results` tool, never an ordinary
interactive conversation. SSE preserves the existing `agent.*` event shape alongside
Find decision and result events. No source-specific filtering belongs in the route.

Browser tab matching consumes provider-declared account-preserving identity selectors.
Document-link canonicalizers may discard account routing and must not be reused
for activating tabs. Browser identity selectors are structured data; matching runs
only trusted fixed operations and never executes provider-supplied regular expressions.
Unprovable account aliases open the source link instead of selecting a possibly
unrelated tab. The tab list stays in Chrome.

### Transient-buffer pattern for unbounded provider state

When a provider library forces state into your process (chat-history libraries, browser-history snapshots), reframe that state as a **drain-and-GC buffer** between the upstream library and the gateway, not a permanent in-memory store. Drain events to gateway documents, then GC the buffer after a TTL. Persistence lives in the gateway DB, not in the provider's volatile process.

- Canonical: `packages/providers/whatsapp/src/message-store.ts`

### Local coding-agent transcripts use source-native adapters

Each coding-agent provider owns its native file paths and JSONL parser. The shared
`createLocalAgentSessionSource()` module owns streamed file reads, incremental paging,
conservative snapshot reconciliation, and per-session local-day documents. Provider adapters emit
only human prompts and completed assistant replies. They exclude tool traces, hidden reasoning,
system context, and automatic subagent sessions.

- Shared module: `packages/source-sdk/src/local-agent-sessions.ts`
- Canonical adapter: `packages/providers/pi/src/index.ts`

### Per-row write epochs fence overlapping syncs

Each collector sync claims a write epoch on its cursor row before it reads the source cursor — the
shared row for a single-host source, the device's own row for a member of a replicated or
partitioned source. It sends that same epoch with every document and analytics page in the run. A
newer attempt on the same row advances that row's epoch. A source wipe advances every row; a stream
wipe, a member's cursor reset, or a member's detach advances that member's row only (a re-home
advances every former member's row and leaves the gaining device's alone) — the row is
kept, never deleted, so a re-join claims past the epoch a sync in flight still holds. The gateway
rejects stale pages before they can change documents, analytics, or the cursor. Snapshot victim
deletion and cursor advance share one writer transaction. Every multi-store source wipe acquires a
source-exclusive umbrella before its first mutation and holds it through document, index, and
analytics cleanup. A stream wipe does the same on its exact member row; a provider wipe uses the
global umbrella. This also blocks a cursor row or source first seen after the wipe starts, which a
snapshot of the rows present beforehand could not do. Multi-source HTTP document ingest acquires its
exact rows together through `SourceWriteEpochFence.runAll`.
Lease grants and releases use that same source-exclusive barrier (device-wide
release uses the global barrier). HTTP admission may acquire a vacant handoff
lease, but documents and analytics re-evaluate deletion authority after entering
their write fence, and hold the fence until the store commit finishes. A queued
page cannot spend its former holder's authority, and a successor cannot acquire
authority halfway through its predecessor's commit. Renewal does not change the
holder and stays inside the admitted page; expiry alone never transfers a lease.
When a replicated source's lease holder applies an explicit tombstone for an item nobody has
deleted before, every sibling cursor is reset and advanced. Document tombstones do that in their
SQLite page transaction. Analytics tombstones hold every cursor-row fence and reset the sibling
cursors inside the DuckDB transaction before it removes the exact victims; a failed reset rolls
the DuckDB transaction back. The siblings' next syncs bootstrap from their local replicas,
repairing a deletion made from an incomplete view, while pages already in flight are rejected on
their old epochs.

That reset happens once per item while its history is kept. Both planes record each
member's verdict on an item another member deleted in `replica_deletion_claims` — `deleted` or
`restored`, one row per (item, member). A sibling whose bootstrap brings the item back makes it
**disputed**: it stays, later tombstones for it (from the holder or any member) are recorded and
stripped so the page still advances, and nobody is reset. The item is deleted once every member
that restored it has itself reported the deletion — by a tombstone, or by its own corroborated
snapshot omissions; a deleter that contributes the item again withdraws its verdict; a
member sent back to bootstrap withdraws its restores and re-vouches for what it still holds; a
member that detaches takes its verdicts with it. Deletions the gateway infers from snapshots
follow the same rule: `document_absences.observed_by` remembers whose snapshot marked each
absence, the sweep records its deletion of a replicated item as that member's verdict and leaves
a disputed item alone, and a restorer's own snapshots omitting an item it keeps alive count on
its `restored` row under the absence policy's two currencies (spaced observations, elapsed age)
before they become its verdict — one snapshot alone never deletes anything. For that to work the
collector sends every member's snapshot, lease or no lease; the gateway reconciles only the
holder's and reads the others for the items they keep alive. Analytics rows go through the same
ledger under the namespace `analytics:<table>`, keyed by the value a tombstone names
(`AnalyticsReplicaClaimRepository`): because the rows live in DuckDB, the verdicts run as small
writer operations that the DuckDB page and the absence sweep call from inside their own
transactions, so a verdict is durable before the rows it concerns change and a failure rolls the
page back; `_analytics_absences.observed_by` attributes row absences the way
`document_absences.observed_by` does, and a fresh row deletion a non-holder names is answered with
`deletionDeferred` so the collector replays the tick rather than advancing past it. The rule is
"restore wins until every restorer agrees" because the gateway cannot tell a stale sibling from a deleter
with an incomplete view, and the common case — a replica that has not yet received the deletion —
converges by itself. Uncontested histories are retired after seven days, once no member is mid-
bootstrap, so the ledger does not grow with every deletion ever made; a restore that arrives
after that costs one more delete-and-reset cycle before it is recognised as a dispute. Disputes
are counted on `GET /admin/sources` (`disputedDeletions`), on the holding member's sync status
(`restoredClaims`), and in `omnesis doctor`. The operator's own `DELETE /documents/:id` ends a
dispute.

- Ledger: `packages/gateway/src/data/repositories/ReplicaDeletionClaimRepository.ts`
- Verdicts applied: `packages/gateway/src/data/repositories/DocumentRepository.ts` (`upsertWithCursor`)
- End to end: `packages/collector/src/e2e/replica-deletion-dispute.e2e.test.ts` (tombstones) and
  `packages/collector/src/e2e/replica-snapshot-dispute.e2e.test.ts` (snapshots only)

The database table and wire field keep the legacy `wipeEpoch` name for compatibility. New code
must treat it as write authority for one attempt on one row, not only as a wipe counter.

- Claim: `packages/gateway/src/http/routes/documents.ts`, `packages/collector/src/source-sync-runner.ts`
- Document fence: `packages/gateway/src/data/repositories/DocumentRepository.ts`
- Analytics fence: `packages/gateway/src/http/services/AnalyticsService.ts`
- Source-wide purge: `packages/gateway/src/http/services/SourceDataRemovalService.ts`

### Routes only call services; workers don't reach into wrappers

HTTP route handlers are 3–5 line adapters: parse body, call the matching method on a domain service, map the result. They do not import repositories, the writer queue, or the scheduler directly. Compute workers consume a typed port (`IComputeScheduler`, defined in `packages/gateway/src/http/services/ports.ts`) — they don't dereference the surrounding scheduler instance.

### Single canonical `ListedDocument` projection

The shape that comes out of `/documents` and the shape the indexer consumes are the **same type** — `ListedDocument`, exported from `@omnesis/source-sdk` and produced by a single `toListedDocument(row)` mapper. No per-package DTO re-derivations.

- Canonical mapper: `packages/gateway/src/data/document-mappers.ts`
- DTO doc: `packages/gateway/src/http/dto/document-dto.ts`

Sources that combine independent entries into one document can declare
`metadata.extra.chunkBoundaries`: strictly increasing UTF-16 start offsets,
beginning at zero, into the literal stored body. The final section ends at the
body's length. The indexer normalizes and chunks each section independently,
without merging or carrying overlap between sections. Include these boundaries
in the source's content hash so boundary changes invalidate embeddings even when
the rendered text is identical. Invalid boundaries fall back to ordinary
document-type chunking.

### Typed worker dispatch + typed WS message registry

The writer/compute worker protocol uses a typed dispatch table derived from `WRITE_OP_DEFS` / `COMPUTE_OP_DEFS` rather than `{op: string; args: unknown[]}`. A handler that isn't registered is a compile error, not a runtime "op not found". Same shape for the WebSocket message contract: `WsMessageRegistry` is a type-level map keyed by message type with payload + response + event schemas, all zod-validated. `PROTOCOL_VERSION` in the hello frame is bumped whenever the registry changes shape.

- WS registry: `packages/core/src/ws-messages.ts`
- Worker dispatch: `packages/gateway/src/workers/protocol.ts` + `packages/gateway/src/scheduler/write-ops.ts`

### A separately deployed protocol is a negotiated range, not a pin

Where the two halves of a wire contract ship on their own schedules — the gateway on one machine, an agent-integration plugin somebody installed once on a harness host — the contract is a **range**. Each side exports two constants, the oldest version it still speaks and the current one, advertises both in its handshake, and builds every payload at the highest version both understand. An older peer keeps working without the fields it has never heard of; a newer one gets them without waiting for its counterpart to be reinstalled.

A schema pinned to a single literal is what this exists to avoid: it makes every contract change an outage for whichever half deploys second. So a versioned payload is a discriminated union over the versions in the range — one strict object per version, each naming its own `protocolVersion` literal — rather than one object whose new fields are optional. Two rules follow. A control frame that follows a payload states the version that payload was built at, so a commit never arrives claiming a dialect its own prepare did not use. And where the same range is declared twice — once in the gateway, once in a standalone plugin package that deliberately imports nothing of Omnesis — the two declarations are held equal by a test rather than by an import.

Upgrade order is not symmetric: the side that _parses_ a handshake must be upgraded first, because an older parser rejects a newer advertisement outright and the peer reconnects against that refusal in a loop.

- Range + negotiation: `packages/gateway/src/subscriptions/delivery.ts` (`negotiatedDeliveryProtocol`)
- Wire schemas: `packages/core/src/ws-messages.ts`; the standalone plugin's copy in `packages/agent-integration/src/protocol.ts`
- Guard over the restated copies: `packages/agent-integration/src/wake-contract-parity.test.ts`

Collectors verify the gateway's `capabilities.sourceContract` range before startup,
source/auth command dispatch, and every HTTP request attempt, including retries.
The verdict is not cached across requests because a gateway can be replaced while
its collectors remain running. Device update and doctor commands stay reachable
for repair. This adds one health request per API attempt; it is a preflight check,
not an atomic binding between the health response and the following request.

- Source wire range: `packages/core/src/source-contract-wire.ts`
- Transport guard: `packages/gateway-client/src/source-contract.ts`

### Agent terminal results own success and retryability

An agent turn's authoritative outcome is the final `agent.message.end` payload,
not an earlier `agent.error` event and not the presence of assistant text.
`message.end.failure` carries the stable code, safe message, backend/model
identity, and retryability; its sibling context assessment records both token
measurement provenance and context-limit provenance. Every backend reports a
trustworthy assessment or explicitly reports `unknown`.

Interactive conversations persist context exhaustion outside `ChatMessage`
history and become read-only. Background workflows classify the terminal result
and settle non-retryable failures; they must never infer success from a resolved
stream, placeholder text, or a partial response. Context/error notices are not
inserted into model-visible history.

- Wire contract: `packages/core/src/agent-protocol.ts`
- Session normalization: `packages/agent/src/session.ts`
- Machine classifier: `packages/agent/src/turn-outcome.ts`

### Conversation transports share one agent session and event stream

Text and realtime voice use the same `AgentSession`, interactive prompt, wrapped
tool handles, canonical history, citation tracking and persistence lifecycle. A
transport can supply a backend for one turn; it must not delegate the request to
another conversational model or maintain a second conversation reducer. The
realtime backend adds spoken-response guidance to the shared prompt and derives
each model response's context from canonical history plus its current audio item.

The existing `agent.*` SSE stream owns conversation state on every frontend.
Voice reuses its snapshot/cursor handoff, tool cards and citation drawer. Its
WebSocket carries audio and media lifecycle controls. The media protocol
advertises a supported range; a client selects a mutually supported version.
An omitted version retains the legacy media format, while the negotiated SSE
version omits the legacy tool-event mirror. Missing capabilities or incompatible
ranges disable the unsupported voice surface without affecting text chat.

Ending a negotiated voice call acknowledges release of its session lease before
the client returns to the text composer. Release follows the canonical terminal
event, without waiting for persistence, so an immediate text send cannot race
the closing audio socket. A transport-owned model context failure is a turn
failure; it must not make the default model's conversation permanently read-only.

The voice lease also participates in ordinary conversation queue admission. Text
can be durably queued during a call and runs after the lease ends; send-now
controls cannot start a second backend in that session. Voice turn admission and
clarification clearing use the queue's existing short serialization barrier,
without holding it across model work.

- Shared lifecycle: `packages/agent/src/session.ts`, `packages/gateway/src/agent/service.ts`
- Realtime backend: `packages/gateway/src/realtime/backend.ts`
- Media boundary: `packages/gateway/src/realtime/service.ts`, `packages/gateway/src/realtime/route.ts`
- Native handoff: `ios/Sources/Omnesis/Coordinators/RealtimeConversationHandoff.swift`

### Something waiting for the owner is signalled, then re-read

When the owner must decide something (a device asking to join, an agent asking
for access, an answer or a watch held for approval), the producer publishes its
topic on `PortalSignals` (`packages/gateway/src/portal-signals/hub.ts`) once the
change is final: when an item arrives and when it is decided. Open portals hear
it on `GET /portal/api/signals` and re-read that topic through its ordinary
authenticated route; the signal carries no data, so it cannot leak or go stale.
Expiry is not signalled: each list carries its items' expiry and the portal
re-reads when the earliest passes. One browser holds one stream for all its
tabs (`packages/gateway/portal/js/lib/portal-signals.js`), since the gateway
speaks HTTP/1.1, and `use-attention.js` keeps the one answer every mark and strip
reads. A new kind of waiting item adds a topic and its publish calls rather than
a poll of its own.

### A credential gate answers from the credential, a sync failure from the failure

`credentialState()` says what state an account's credential is in. The
collector reads it before every sync tick, and a state that blocks parks every
source under the account in `needs-auth` and pushes a re-auth reminder to the
operator's devices — so it must answer from the stored credential, never from
whether a request just succeeded. A live probe cannot tell "the service is
unreachable" from "the user revoked us", which makes every network blip and
every upstream outage a re-auth prompt that re-authorizing would not fix. A
provider whose SDK refreshes silently may let it, but only if it can name the
failures that mean "the user must come back"; every other failure leaves the
credential connected.

A state rather than a boolean because the interesting cases are the ones a
boolean cannot carry. A credential that cannot be read — a locked keyring, an
unmounted volume — is `unknown`, which is a failure to answer the question
rather than an answer, and does not park anything. A grant that is alive but
too narrow is `scope-insufficient`: nothing has failed, so the source keeps
reaching what it can reach. And a grant with a deadline stays `connected` and
names the deadline, so a host can warn before it lapses instead of discovering
it afterwards. Each state is named for the remedy, because that is the only
thing anyone downstream does with the answer.

Credentials that have genuinely stopped working are a sync concern. Providers
map their SDK's errors to a typed `SyncError` at the sync boundary, so the
collector classifies on evidence instead of pattern-matching prose — an
untyped auth failure whose message names neither the status nor the condition
lands in `unknown` and reaches the operator as a generic error with no
remedy attached.

A failure that will not clear until the operator acts on the collector's host
— an access grant the OS keys on the executable and never prompts for — is
raised with a structured `SyncRemediation` beside its message (`summary`,
`steps`, `executable`, `restartRequired`). The collector ships it on
`sync.status`, the gateway persists it beside `last_error` and serves it on the
display status, and the portal, `omnesis status` and the doctor render it as
the row's affordance in place of the raw message; the prose form is derived
from it (`formatSyncRemediation`) so a log line and the card never disagree.
Shared code names no source and no OS grant: the provider that recognised the
condition authors the remedy (`fullDiskAccessRemediation` in `@omnesis/core`
is the one macOS builder every local-database provider and the installer share).

- Offline gate: `packages/providers/granola/src/index.ts`, `packages/providers/strava/src/index.ts`, `packages/providers/notion/src/index.ts`
- Named-failure gate: `packages/providers/outlook/src/provider.ts` (`needsUserInteraction`)
- Error mappers: `packages/providers/google/src/api-error.ts`, `packages/providers/notion/src/api-error.ts`, `packages/providers/apple/src/db-helpers/internal.ts` (a local store rather than an API: a refused read becomes `permission`, a locked one `transient`)
- Structured remedy: `packages/types/src/sync-error.ts` (`SyncRemediation`, `formatSyncRemediation`), `packages/core/src/sync-remediation.ts` (`fullDiskAccessRemediation`, `syncRemediationSchema`)
- Consumer: `packages/collector/src/sync-dispatcher.ts`, `packages/collector/src/error-classifier.ts`

### A connect flow shows things and asks things

`authenticate(session)` is how a source connects an account. The session offers
two primitives: `show` puts something in front of the operator and returns,
`ask` puts something in front of them and waits for the typed answer that
challenge produces. Everything else is a challenge kind — a redirect, a code, a
pairing code, a set of fields, a third party's widget, or a notice that says
what is happening while nothing is being asked.

Two rules follow from source encapsulation. A challenge carries its own title
and instructions, because a client composing that sentence would need a branch
per source; if a platform's name appears in the portal or the CLI, that is the
bug. And a value the operator supplies is asked for rather than pre-collected,
so a re-authentication whose stored credential is the very thing that stopped
working can ask for a new one instead of failing.

A field challenge is declared with the same schema a source uses for its
settings. That schema is a parser and cannot cross a wire, so the wire form
carries the derived form instead, and the answer is checked against the schema
on the host — the boundary that decides, because a client is not the only thing
that can post one.

The call stays resident for the whole exchange. A pairing that holds a socket,
and a redirect this machine catches on loopback, have nowhere else to live.

- Contract: `packages/source-sdk/src/auth-session.ts`
- Session implementation: `packages/collector/src/auth-subprocess.ts`
- Generic rendering: `packages/gateway/portal/js/components/auth-flow.js` (`ChallengeStep`), `packages/cli/src/auth-flow.ts` (`renderChallenge`)
- Examples: `packages/providers/github/src/provider.ts` (fields), `packages/providers/whatsapp/src/index.ts` (a code nobody answers)

### The writer is one thread: keep work off it, and keep it interruptible

SQLite admits one writer, so the gateway funnels every write through a single
worker. That worker is therefore the gateway's one point of contention: while
it is busy, every other write on the machine waits — a phone note, a collector
sync, the creation of an answer task. Two rules follow, and both have been
learned the expensive way.

**Resolve on a reader; hand the writer finished rows.** A lookup inside a
writer transaction charges the whole gateway for it. Link resolution did this
for non-url link types on the reasoning that the lookup was cheap and in the
same transaction — true until a source arrived emitting hundreds of
`references` links per document, at which point one document became one
transaction holding the write lock for seconds, and minutes under load. Do the
reads on the io read handle, pass the results through, and guard the gap:
carry the source row's `content_hash` for optimistic concurrency, and make any
foreign key you write `EXISTS`-guarded, because a target found on a reader can
be deleted before the writer applies it. An unresolved row is recoverable; a
dangling one is not.

**Bound the work, not just the batch.** A writer op that iterates must commit
in sub-batches and check its preempt token between them, so its unit of
lock-holding is a fixed number of rows rather than however many one input
happens to carry. Stamp any "this is done" marker only after the last
sub-batch, so an interrupted item is redone whole rather than mistaken for a
finished one.

The same discipline applies to reads that run on a shared io worker: a query
whose filter is an expression no index can serve (`COALESCE(merged_into, id)
IN (…)`, `LENGTH(content)`) does work proportional to the table, not to the
batch, however small the batch is. Resolve the batch to concrete ids first and
read through an index. Where the plan is load-bearing, pin it (`CROSS JOIN`,
`INDEXED BY`) and assert it in a test: both shapes return the same rows, and
only the plan says what it cost. A column stored after a document's `content`
(`metadata` and every later one) costs a walk through that content's overflow
pages; when a query needs only such a value for many rows, keep it in an
index on an expression. SQLite reads an expression index as covering only
when the query names it with `INDEXED BY` and does not also group by the
expression in the same `SELECT` (`PERSON_CHANNEL_COUNTS_SQL`).

The gateway can keep `sqlite_stat1` current (`data/planner-statistics.ts`, off
unless `gateway.backfill.plannerStatistics.interval` is set): `PRAGMA optimize`
names the tables that need analysis, the writer analyzes them one index at a
time under an analysis limit, and a finished pass moves the schema cookie so
read connections reload the statistics together. Statistics help, but they do
not replace a pin: an install without the task has none, and an approximate
analysis rates every key repeated more than the limit alike. Write a keyset
cursor as a row value, `(ts, id) < (?, ?)`, never as `ts < ? OR (ts = ? AND
id < ?)`: with statistics the planner splits that OR into a multi-index OR
and sorts the whole match. For mixed directions, bound the leading column and
exclude the cursor's tie: `ts <= ? AND NOT (ts = ? AND id <= ?)`.

**A long read holds the WAL open.** The writer checkpoints between ops once
about 2,000 frames wait, rewinds the WAL once it passes its 64 MiB size limit,
and cuts the file back to that limit in slices between ops, never in a commit
(`workers/wal-checkpoint.ts`). SQLite gives a checkpoint no frame limit, and
a reader holding an old snapshot pins every frame written after it. A
statement or open iterator that runs for a minute on an `omnesis.db` read
handle therefore lets a minute of writes pile up uncopied, and the first
checkpoint after it ends copies all of them in one writer hold. It also keeps
the WAL from rewinding: the writer can rewind only at an instant when no reader
is mid-statement, waits about 100 ms for one, then backs off, so back-to-back
long scans let the WAL grow for as long as they last. Page a full-table read
by keyset in separate statements rather than iterating it under one snapshot.
Pages read different snapshots, so say why the combined result is still the
one a single snapshot would give: an optimistic version the write path bumps
and the apply path checks (`computeSourceStatsRow`), a value that changes only
by publishing a new generation, re-read after the last page
(`readLiveDfTable`), or an argument that the caller tolerates each row being
read as of its own page (`listDocumentIds`). Where none holds, read in one
transaction and say so. A `LIMIT` is no bound if no index matches its
`ORDER BY`: the planner sorts the whole filtered set first, evaluating every
selected column for every row. Name the index with `INDEXED BY`, as
`fetchDateExtractionBatch` does, so that losing it is an error rather than a
silent full sort.
A backlog left in the WAL by an earlier gateway is likewise one uncapped copy;
the gateway drains it at boot, when the migration handle closes, before the
writer starts.

**A new source is a new load.** A source that emits an unusual number of links,
people or documents per item changes the arithmetic every consumer of that data
assumed. Before enabling one, look at what it costs the writer.

The main thread is held to the same discipline: it is the event loop every
request waits on, so no synchronous segment on it should run past about 50 ms.
[`stall-investigation.md`](stall-investigation.md) gives the rule, the fixes
that have worked, and how to find the culprit when the gateway reports a stall.

**A read that leaves the main thread is declared once, as a read port.** A
port is an object of plain functions that take a database handle first
(`scheduler/read-port.ts`), registered by adding it to `IO_READS` in
`scheduler/io-read-ports.ts`. That set gives the io worker one `io.<name>` op
per read and the gateway's `IoGate` the async form that enqueues it.
`directReadPort` runs the same functions on the caller's handle
where there is no read worker, as in storage-only tests. Both forms run the
same code, so a test on the real io worker can assert that each returns exactly
what the direct read returns (`toStrictEqual`), which also catches a result
that does not survive the structured clone: a clone keeps sets, maps and dates
but drops functions, symbol keys and prototypes, so a read returns plain data.
Every port read runs at `background` priority on the worker's `omnesis.db`
handle, so a read that needs `user` priority (search's
`io.knowledgeDocumentsReadable` and `io.agentSearchProvenance`) or another
store's handle (the Watch journal's
`io.watchDocumentHistories`) is still written out as its own op.
A read the caller must see in the same snapshot as its other reads, or one that
belongs inside a writer transaction, stays where it is.
`http/services/status-cache-reads.ts` and `brain/knowledge/selection-reads.ts`
are examples.

### A search somebody waits for never waits for background work

Searches come in two priorities (`priority.ts`). `SearchLanes`
(`search/search-lanes.ts`) starts one somebody waits for at once and runs
background ones, such as the Brain's, one at a time and only while nobody
waits for another; one held back for five seconds starts anyway. The search
worker pool then takes waited-for calls first and has a background call give up
its worker when no other is free, and only waited-for searches use the row
readers. Search workers, row readers and the read workers reserved for
interactive reads keep the gateway's own OS priority; the other compute
workers are niced.

A search with no priority counts as waited for, so forgetting to say costs
background work rather than the owner. Code that searches for its own purposes
says so: `createGatewaySearchPort` takes the priority as an argument, because an
agent's tool calls arrive through its process's message stream, outside any
request's context.

### A DuckDB store is opened once per process, and once per machine

DuckDB guards its database file with a POSIX record lock, and POSIX record
locks belong to the process, not to the handle that took them: closing _any_
other handle to the same file, anywhere in the process, releases every lock
the process holds on that file. The analytics writer therefore loses its
exclusive lock the first time anything else in the gateway opens the same file
— a per-query sandbox instance, a probe, a backup taken through a second
handle, or a user query calling `read_blob` on the store's own path — and
keeps writing without noticing. From then on a second process can open the store read-write,
and two writers checkpointing over each other's blocks lose rows first and
leave a file that no longer opens with its own key eventually.

Two rules follow. **One instance per store.** Everything that touches
`analytics.db` in the gateway goes through `AnalyticsConnectionPool`'s single
instance — user SQL is one prepared SELECT whose syntax tree DuckDB's own
parser has vetted for file functions, on a dedicated connection inside a
read-only transaction, with external access disabled instance-wide and an
allow-list naming only the store's own files and its spill directory (where
backups and exports are staged before they move). Never open the file again
in-process, not for a probe and not for a backup; the pool has a method for
each. **One gateway per config dir.** The
gateway takes `gateway.lock` in its config dir before it opens any store and
refuses to boot while another live gateway holds it, so a duplicate process
never reaches the stores.

A DuckDB error that names the key ("Computed AES tag differs", "could not be
opened with the configured encryption key") is what a damaged block looks like
too. Surface DuckDB's own words and keep the file: the analytics store holds
rows nothing else can rebuild.

### A snapshot is a claim, and only a complete read may make it

`SyncResult.presentExternalIds` — and its structured twin `presentIds` — is a
source asserting _this is everything I hold_. The gateway acts on the assertion
by deleting every document it stores for that source that the assertion does not
name. So a snapshot assembled from a read that skipped an address book, a
repository, an account or a page is not a smaller snapshot; it is an instruction
to delete whatever the skipped part of the read would have contained.

The two outcomes are not symmetric, and that asymmetry is the whole rule.
Withholding costs one cycle of deletion detection: nothing is removed, the next
tick tries again, and a deletion that happened meanwhile is found then. Emitting
a wrong one costs the corpus, and nothing upstream puts it back.

Build the snapshot through `SnapshotEnumeration`. It is declared with the
partitions the source **discovered**, ids enter only through `cover()` — a claim
that one named partition was read in full — and `result()` returns `undefined`
unless every discovered partition was covered. That last rule is what makes
_forgetting_ safe: a partition dropped by a bare `continue`, a swallowed
exception or a branch nobody thought about is never covered, so it holds the
snapshot back rather than silently shrinking it. Two further defaults come with
it. Discovering no partitions at all withholds — an address book that has moved
and an address book that is empty are not the same fact — while an _empty_
partition that opened and holds nothing is covered with no ids, which publishes
`[]` and reconciles the source to zero.

That last point is the line the class is drawn along, and it is worth stating
because the tempting mistake is on the other side of it. A source withholds when
it **knows it did not look everywhere**; it does not withhold because the answer
looks too small. It cannot judge that — it has no idea how many documents the
gateway holds — and a magnitude veto here does not delay a suspicious deletion,
it cancels one: a withheld snapshot tells the gateway nothing, so nothing is
marked and no deadline runs. An operator who empties a source would find Omnesis
still holding it, which is a privacy failure worse than the bug such a check
guards against. Magnitude belongs to the gateway, which marks absent documents
with a deadline and corroborates across reads before deleting.

Withholding is all-or-nothing, though, and for a source with several backing
stores that is a steep price: one address book that will not open suspends
deletion detection for the two that did, for as long as it stays broken — which,
for a revoked permission, is until someone notices. Such a source can narrow the
assertion instead. `claims()` returns one entry per partition that _was_ read in
full, and `SyncResult.presentClaims` carries them; the gateway judges only the
documents belonging to a claimed partition and leaves the rest untouched.

The two halves of that have to agree. A claim names a partition; a document
belongs to one because the source stamped `DocumentInput.partitionKey` with the
same name. A claim on a partition whose documents carry no key names nothing, so
the deletions the source is asking for silently never happen — which is why the
snapshot-contract test requires a package emitting `presentClaims` to stamp
`partitionKey` somewhere. Setting `presentExternalIds` and `presentClaims` on one
page is refused rather than resolved: a complete read vouches for the whole
source, including documents stored before the source had partitions at all, and
claims are the degraded cycle's form.

Where a source cannot use the class — an accumulator carried across sync calls,
say — the same discipline applies by hand: every skip poisons a flag, and the
flag suppresses the emission.

- Seam: `packages/source-sdk/src/snapshot.ts`
- Canonical adopter: `packages/providers/apple/src/contacts.ts`
- Hand-rolled equivalents: `packages/providers/notion/src/databases.ts` (`snapshotDirty`), `packages/providers/github/src/commits.ts` (`snapshotIncomplete` + a plausibility floor)
- Guard: `packages/source-sdk/src/snapshot-contract.test.ts` + `snapshot-emitters.json`
- End-to-end: `packages/collector/src/e2e/snapshot-absence.e2e.test.ts`

### How current a source is has two dates, and neither is the clock's

`sync_state.last_sync_at` says a sync ended. It does not say what was read. Any
code that draws a conclusion from something being _absent_ (a watch, a brief, an
answer) asks `packages/gateway/src/source-frontiers/` instead, and never
compares a sync time with `now()`.

- _Checked through_ is when the last finished read of the service **began**.
  _Vouched through_ is the instant through which everything the service knew is
  stored. Both commit with the page they describe, never beside it.
- A source vouches only where the service's protocol proves completeness, and
  declares it (`frontier: { vouches: true }`). A part it could not reach is a
  named gap, and a gap withholds the claim.
- A partitioned source, or one several browsers push their own pages into, is
  as current as its slowest device; a source whose devices read the same account
  is as current as the furthest of those that announced the strictest standard.
  Only a device that brings the source's data is listened to. Revoking,
  detaching or setting a device aside removes it from the count, and a source
  left with nobody is not current rather than silently fine.
- What a device announced decides the standard, not the source type: a host from
  before the announcement is judged by the clock, exactly as it was.
- A stored page is not yet something a watch has read. A report counts for a
  watch only once the journal drained past it (`settling.ts`).
- A wipe forgets the dates and keeps who reports, so a source being read again
  is waited for instead of falling back to the clock.
- The name of a gap can be the name of something private. A reader limited to
  part of a source learns that it is behind, never what is missing.
- Unknown is shown as unknown. No surface turns a missing date into a healthy
  one.

### A source never cuts content; items and parts come from the builders

A document that holds many separately written things (a chat's day, a day of
calls, a session) declares its **items**: for each one an id that is the
platform's own and unique across the source, its time, its author as the
source names them, the item it answers, and where it sits in the body. The
body stays the only copy of the words. Offsets are never computed by hand:
`ItemizedText` writes the body and the declaration together, so a name that
grows or a message that arrives out of order cannot leave an offset pointing
into the wrong text.

No source truncates. Content past a size limit continues in further documents
("parts"): `renderItemizedParts` for a body made of items, which never cuts a
block, and `renderTextParts` for one long text, which cuts at a paragraph, a
line or a space before it cuts mid-word. Part 1 keeps the whole's
`externalId` and later parts take `<id>#part-N`, so a body that fits is
byte-identical to what the source wrote without the builder. The gateway
treats the parts as one document: the write that stores a shrunken whole
removes the parts it no longer has, and a tombstone, an absence, an owner's
delete, retention and a replica's verdict each apply to the whole whichever
part was named.

A ceiling on what is read at all (how much of one message is downloaded, how
much of a page a browser captures) is a separate decision. It is named as a
constant, logged when it applies, and reported to the owner where it changes
what is indexed; it is never a silent `slice`.

Both declarations are optional and additive. A document without items behaves
as it always has, and the gateway drops a declaration that does not describe
the body it came with while still storing the document.

- Contract and builders: `packages/types/src/document-items.ts`
- Canonical adopters: `packages/providers/whatsapp/src/normalizer.ts` (items, split days), `packages/providers/maildir/src/normalizer.ts` (one long text)
- Storage and the one-unit rules: `packages/gateway/src/data/document-items.ts`
- Guards: `packages/types/src/document-items.test.ts`, `packages/gateway/src/data/split-documents.test.ts`
- Reviewer checklist: `.agents/skills/source-review/SKILL.md` § 7.1

### An analytics table declares how its rows are addressed

A delete, a snapshot, the arrival that clears a pending absence and a replica's
verdict on a deletion all name a row, and three of them record what they named
in a ledger keyed by one text column. So the name has to be a string, the same
string wherever it is derived, and — for the tables that have always had a
one-column key — the string those ledgers already hold.

`AnalyticsTableSchema.deleteKey` declares the columns that name a row,
defaulting to the primary key. It lives on the table rather than on the page
because it is the key space every ledger built on that table records under: a
page free to pick its own column can address one table two ways, and the
ledgers then hold keys from both with nothing to tell them apart. A key coarser
than the primary key is legitimate and means a group — a source that re-reads
an activity names the activity, not each of its comments — and saying so at the
declaration is what makes the blast radius visible where the table is defined.

Pages name rows as records over that key (`TableWrite.deletedKeys`,
`presentKeys`); the single-column spellings normalise into them at one seam,
and both on one write is refused rather than merged. `encodeRowKey` is the
canonical text form: one column encodes to the bare value, so no stored key
changes meaning, and a wider key to a JSON array in the declared order, which
distinguishes tuples a joined string cannot. `rowKeyExpr` is the SQL half, and
the pair is checked against each other over real rows — a difference between
them is a delete that removes nothing and an absence nothing ever clears.
At the gateway, `encodeTypedRowKeys` casts wire values through the declared
SQL column types before encoding them. The same path names arrivals, snapshots,
tombstones and replica verdicts, preserving timestamp precision and numeric
representations without duplicating DuckDB's coercion rules in JavaScript.
Structured or missing tuple-key values are rejected at the boundary.

A table several accounts write needs a primary key that is unique across
them. When upstream ids are only unique within one account — two linked
accounts that both see a shared calendar list the same event under the same
id — the account column joins the primary key, and `deleteKey` keeps naming a
row by the upstream id, which is unique inside the account scope every delete
and snapshot already runs in. A table created under the narrower key is rebuilt
with the wider one when its source next registers the schema (`widenPrimaryKey`
in the table manager): adding columns to a unique key keeps it unique, so every
row survives, and its temporal projections are re-keyed in the same
transaction. A key that would replace a column is never rebuilt. While a gained
column is NULL on some row the widening waits — one warning, the old key kept,
pages still landing with its meaning — and the next registration after those
rows are claimed or dropped performs it. A producer that predates the widening,
such as a rolled-back collector, declares a strict subset of the wider key; when
it addresses rows by the same delete key, the table keeps its wider key and that
producer's rows land under it.

A projection's id is derived from its row key, so a rekey changes ids that
temporal annotations in the main store link to. The analytics store cannot
commit with the SQLite writer, so every id change is recorded in
`_temporal_projection_moves` in the DuckDB transaction that makes it, and the
gateway drains that ledger onto `temporal_annotation_projections` after the
commit and again at boot. Replaying a generation is harmless, which is what
covers a crash between the two commits.

A producer that predates the declaration keeps working: a page naming a column
for a table that declares no key adopts it as that table's key and records the
adoption, after which a page naming a different column is refused. Keys left
under a key space the table no longer uses are dropped when a snapshot next
reconciles it.

- Contract: `packages/source-sdk/src/table-write.ts`, `row-key.ts`
- SQL half: `packages/gateway/src/analytics/row-key-sql.ts`
- Applied: `packages/gateway/src/analytics/table-manager.ts`
- End-to-end: `packages/collector/src/e2e/analytics-row-key.e2e.test.ts`

### Nonfatal sync diagnostics preserve assessment scope

Nonfatal sync diagnostics distinguish no assessment from recovery: omitted `issues` preserves
the member's durable warnings; completed `issues: []` confirms a whole-report recovery. The
optional `issueAssessments` list limits replacement to exact `(code, scope, subject)` keys.
Runtime snapshot guards use that partial form so a valid snapshot for one analytics table cannot
clear a provider's incomplete enumeration or an unassessed sibling table. Malformed partial
assessment metadata must never fall back to whole-report replacement. These diagnostics carry
no cursor or write authority.

### Structured pages remain durable until both data planes finish

A structured source's output is prepared in `pending_source_pages` before its
first analytics write. A restarted collector replays that exact output, including
resolved table schemas, rather than refetching a possibly different upstream page.
Each ordered analytics write has a receipt in the same DuckDB transaction as its
mutation. Replaying a committed coarse-key deletion therefore cannot clear rows
another member contributed meanwhile. A deferred replica deletion earns no receipt.

The SQLite document/cursor commit marks the pending page committed atomically;
it does not discard it. Post-cursor snapshots still have to finish and acknowledge
the page. Their stable observation identities also deduplicate SQLite restorer
omission evidence. Explicit reset, wipe, detach and source removal cancel affected
journals; claiming a new attempt does not. Journals are excluded from seeded-state
exports because they carry unfinished write authority. Receipts are retired when
a new active page reaches the same cursor scope, never by expiring a paused page.
These are replay guarantees, not a transaction spanning SQLite and DuckDB.

- Journal: `packages/gateway/src/data/repositories/PendingSourcePageRepository.ts`
- Atomic receipt: `packages/gateway/src/analytics/page-receipt-store.ts`
- Recovery: `packages/collector/src/e2e/source-pending-page.e2e.test.ts`

### An irreversible operation gets a floor, and the floor is a config knob

Deleting the operator's data is the one thing the gateway cannot take back, and
several code paths reach it by _inference_ rather than instruction: a source
snapshot that stops naming a document, a re-walk that came back smaller than the
drive was known to be, a write attempted on a volume that may be full. Each
inference is drawn from a signal that a failure imitates exactly — an
impoverished read, a throttled page, a scope narrowed by a re-consent all look
like the real thing.

The rule is not "be careful". It is: **name the floor, and make it a knob.**
Write the threshold as a named constant or a `gateway.*` config entry whose
JSDoc states the asymmetry in words — what it costs to be wrong in each
direction — so a later reader can see that the number is a safety bound and not
a tuning preference. Where the floor is a delay rather than a refusal, prefer
requiring _two independent currencies_ to spend it: a count of corroborating
observations and a span of elapsed time. Either alone has a failure mode the
other covers, and stating both makes the mechanism honest about what it is
actually waiting for.

Never make the floor permanent. A legitimate deletion has to land eventually, so
the floor delays or demands corroboration; it does not refuse forever.

- `packages/gateway/src/data/repositories/AbsenceRepository.ts` — a snapshot's
  omission carries a deadline in observations and time before it deletes.
- `packages/gateway/src/data/repositories/ReplicaDeletionClaimRepository.ts` — a
  deletion one replica reports and another still holds waits for the holder's
  agreement, and is never re-applied in a loop.
- `packages/providers/outlook/src/onedrive.ts` (`MIN_REWALK_COVERAGE`) — a
  re-walk that found less than half of a known drive does not reconcile.
- `packages/config/src/config-schema.ts` (`minFreeDiskMb`) — ingestion pauses
  rather than writing under low disk.

### `omnesisConfigSchema` over ad-hoc constants

Operational tunables (slow-op budgets, chunker dimensions, embedder timeouts, HTTP timings, indexer pacing) live in one zod-validated schema in `@omnesis/config`. Hardcoded literals scattered through source files are a regression — when you introduce a new tunable, add the schema entry first and read through the live config rather than reading the literal.

- Canonical: `packages/config/src/config-schema.ts` (`omnesisConfigSchema`)

### Fixed analytics schemas evolve additively; dynamic columns opt in

A fixed source schema may gain columns across releases, but a separately deployed older client can
keep sending its older schema. Omission from that stale schema is not a deletion: fixed schemas only
add columns. A source whose upstream user can add, rename, or remove columns declares
`dynamicColumns: true`; only those schemas archive omitted columns. Notion database properties are
the canonical dynamic case, and their stable source-column IDs preserve this intent for older
collectors that predate the flag. A source-scoped token cannot opt a schema into destructive dynamic
evolution, and an existing table accepts schema mutation only from its owning source type. This
asymmetry preserves new release-managed columns under mixed client versions while retaining
user-driven column deletion for genuinely dynamic tables.

- Contract: `packages/source-sdk/src/structured-source.ts` (`AnalyticsTableSchema.dynamicColumns`)
- Evolution: `packages/gateway/src/analytics/table-manager.ts`
- Canonical dynamic source: `packages/providers/notion/src/schema-mapper.ts`

### Source-owned temporal projections beside LLM-owned annotations

Time-addressable facts have three deliberately separate owners. A source may
declare a deterministic `temporalProjection` on its analytics or document
schema when the source already exposes a low-volume, structurally defined
interval (for example, a calendar occurrence or location visit). The gateway
materializes those `tp_` rows in the same transaction as the source data and
replaces them only when that source emits the owning record again. Existing
records are not inferred or backfilled merely because a projection declaration
is added.

The cognition agent owns `temporal_annotations`: selective interpretations that
add meaning beyond a source fact. Agent mutation tools accept annotation ids
only; projections are immutable through the agent surface. The date recognizer owns
mentions: dates written in a document's text, extracted deterministically in
the background and read from `document_extracted_dates`. A mention says only
that a document names a day, a span or a month. Which extracted dates count is
decided once, at extraction (`enrichment/dates/mention-bounds.ts`), and stored
as day bounds beside the date. A mention matches a window only when it starts
or ends inside it, a conversation repeating it counts once, and the layer is
paginated in SQL because it is corpus-sized. The gateway reads mentions only
for callers that name the `mention` origin; the agents' `temporal_query` tool
names every origin by default. Reads go through the
single `temporal_query` contract, which returns every origin with provenance,
coverage, and query-bound cursor pagination. `semanticTimeColumn` remains the
analytics table's primary event-time hint for SQL, discovery, and citation; it
does not opt a table into projection materialization.

- Source contract: `packages/source-sdk/src/structured-source.ts`
- Unified read model: `packages/core/src/temporal.ts`
- Materialization: `packages/gateway/src/analytics/temporal-projection-store.ts`,
  `packages/gateway/src/enrichment/temporal-projections/document-storage.ts`
- Federation: `packages/gateway/src/enrichment/temporal/temporal-query-service.ts`
- Mentions: `packages/gateway/src/enrichment/temporal/temporal-mentions.ts`

### Zod at the route boundary

Mobile source permission health follows the same boundary rule: each phone submits one complete
capability snapshot for each source membership, validated strictly before the service layer. The
gateway persists every member's snapshot atomically with its receipt/expiry metadata; sync volume is
never used as a permission signal. Source-owned labels, impact text, remediation, and repair actions
cross the shared contract, so shared gateway and client code must not branch on a source name.
Known permission losses are member-local, while an overdue-report reminder is source-wide and opens
only when every reporting member is stale. Reminder publication reserves episode authority, retains
content and commits that authority in one writer transaction, then emits a content-free wake.
Lifecycle changes that invalidate a source or membership (disable, removal, re-home, detach,
revocation, or device deletion) clear the affected episode and queued copies in the same writer
transaction.

Every HTTP route validates its body via a per-route zod schema in `packages/gateway/src/http/schemas/`, applied by a `validate(schema)` middleware. Handlers read `c.req.valid("json")`. The schema's inferred type is the cross-package contract — collector and CLI import the inferred type, not a hand-maintained DTO.

### Validating branded ID constructors

`SourceId(s)`, `ProviderId(s)`, `DeviceId(s)`, `Scope(s)`, `AccountId(s)`, `SourceType(s)`, `ProviderType(s)` validate input and throw `BrandedIdError` on bad data. `as SourceId` casts are forbidden; for untrusted input the `tryX` parallels return `null` instead of throwing. DB-row reads use the validating constructor at the boundary.

- Canonical: `packages/types/src/ids.ts`

### Numbered, then keyed migrations

`omnesis.db`'s schema is migrated in two phases (`data/migrations.ts`). The **numbered chain** (`MIGRATIONS`) is versioned by `PRAGMA user_version` and closed at `LEGACY_SCHEMA_HEAD`: an install behind it replays the rest of the chain in order, as every earlier build did, and a contiguity test (`schema.migration.test.ts`) fails if the chain develops a hole or gains an entry. Once a database has run the whole chain it switches, in one transaction, to `user_version` = `KEYED_SCHEMA_VERSION` and an `applied_migrations` table. From then on every **keyed migration** (`KEYED_MIGRATIONS` in `data/keyed-migrations.ts`) it has not recorded runs in list order and is recorded by key. `KEYED_SCHEMA_VERSION` is far above any numbered version, so a build from before keyed migrations reads such a database as newer than itself and takes its own downgrade path.

Every new migration is keyed, with a permanent key (`YYYY-MM-DD-short-name`) and an explicit `invalidatesSourceCursors`. A key is never reused, renamed or removed; an obsolete migration becomes a no-op **tombstone** under the same key. A migration ported from a fork or cherry-picked onto a release branch keeps its key, so a database that already ran it never runs it again under another name.

A release cut from a branch, or a fork, can apply keyed migrations in an order `main` does not, so its databases reach `main`'s list with later migrations already applied. Each keyed migration must reach the same schema whichever of the others already ran — in particular, a table rebuild copies every column the table has rather than a fixed list. `scripts/release/released-migrations.json` records each release's migrations in its order (`npm run release -- version` writes it; `release -- sync-main` carries a patch's entry to `main`), and `migration-convergence.test.ts` replays every recorded order over a database the v0.6.0 release created and requires the schema and row counts of a straight upgrade. It also fails when a key a release applied has left `main`'s list.

The downgrade check (`runDowngradeCompatCheck`) logs keys a database has that the running build does not know, and resets each source whose cursor row is stamped (`sync_state.cursor_compat_keys`) with a cursor-changing keyed migration the build does not know. Stores derived from `omnesis.db` compare `migrationGeneration` — the numbered version, or a digest of the applied keys — rather than `user_version`, which no longer moves.

A standing migration-idempotency fixture guards the replay path: a checked-in **deterministic seed** (`packages/gateway/src/data/migration-idempotency-seed.ts`) materialises representative historical rows; the test (`migration-idempotency.test.ts`) boots it through the real `createDatabase` open path twice and asserts preservation and a no-op second boot. This is a partial-schema sentinel, not a complete released database. Keep its schema version tied to the shape it actually builds and at least three versions behind the numbered head; do not relabel old DDL merely to advance the number. Its first boot also runs every keyed migration, and its second boot must record nothing new. When a migration changes a seeded table, extend the preservation assertions. Release-produced fixtures separately prove that a complete installed schema upgrades correctly.

- Canonical: `packages/gateway/src/data/migrations.ts`

### A migration is proved against an install that already holds data

Every migration has its own test, and each builds the tables it transforms.
The integration obligation is the tail running in order, through the production
open path, over an installed schema. A minimal unit fixture can miss a unique
index or an interaction with data transformed by the preceding migration.

`migration-tail.test.ts` covers a populated tail by opening at head, undoing what the
tail added, winding `PRAGMA user_version` back, planting the rows an older install
would hold, and opening again through `createDatabase`. Everything the tail does
not touch is then shaped exactly as the product creates it, so a planted row is
a row the real code would have written, and what runs is the real runner over
the real migrations.

`release-upgrade.test.ts` complements that constructed fixture with a database
produced by a pinned release checkout. Its generator, manifest and compressed
database are checked in. The manifest records the producing revision, checksum
and expected rows; preservation includes source identities, opaque bookmarks,
documents, access grants and manual person decisions. Its cursor sentinels prove
storage preservation, not provider resumption; provider state tests must prove
that separately. Never substitute a production corpus for this fictional fixture.

The wire has the same obligation and a different fixture. An operator upgrades
the gateway first, so every field a release adds has an older spelling still
arriving from a collector or a phone that has not caught up.
`old-collector-wire.e2e.test.ts` sends those older shapes as hand-built request
bodies — deliberately not through a collector, which would send today's shape
and so could never exercise the one under test.

- Schema tail: `packages/gateway/src/data/migration-tail.test.ts`
- Released install: `packages/gateway/src/data/release-upgrade.test.ts`
- Wire: `packages/collector/src/e2e/old-collector-wire.e2e.test.ts`
- Idempotency: `packages/gateway/src/data/migration-idempotency.test.ts`

### Portal DOM fixtures keep their environment until cleanup finishes

Unmount portal fixtures with `await act(() => render(null, host))` before
restoring globals, mocks or real timers, or removing the host element. Passive
effect cleanup runs after unmount; the fixture's browser environment must remain
available until it finishes. Keep the `act` callback synchronous when it only
unmounts, so cleanup exceptions propagate. A synchronous rendering helper can
call synchronous `act` directly; its cleanup finishes before the call returns.
Tests that reset modules use the renderer and `act` from the same fresh module
graph.

Production `useLayoutEffect` belongs to synchronous authority cancellation, focus
ownership and route snapshots. Ordinary passive subscriptions retain `useEffect`;
their fixtures keep the environment alive through disposal. Immediate-unmount
assertions remain inside the synchronous part of an `act` callback, before any
await or passive flush. A genuine asynchronous race keeps its unmount and delayed
settlement assertions in one `act` scope.

- Canonical: `packages/gateway/portal/js/components/telemetry.test.ts`, including
  the cleanup-order and cleanup-error regressions.

### File-backed SQLite logic-test fixtures

When a gateway query or writer test needs a raw SQLite file, create a unique
temporary database per test and select `journal_mode = WAL` and
`synchronous = FULL` before `runSchemaSetup` / `runMigrations`. Apply both PRAGMAs
to every additional writable fixture database. This uses the gateway's journal
layout while retaining fully synchronized commits and avoids recreating a
rollback journal for every migration. Keep the full schema and migration path,
independent database handles, and every data assertion. Close all handles before
removing the owned temporary directory, including its WAL and shared-memory files.

Migration, crash-recovery and journal-specific tests retain the connection settings
their assertions require. When measuring effective PRAGMAs, inspect them after a
real write: SQLite can apply its WAL synchronization default lazily.

- Canonical: `packages/gateway/src/near-dupes/meta.test.ts`

### A source id names either a type or one account of it

`sourceIdAddresses(name, sourceId)` is the rule: a bare type (`gmail`) covers
every account of that type, and a qualified id (`gmail:me@example.org`) covers
exactly itself and nothing else. `sourceTypeOf` / `sourceAccountOf` split an id;
neither half is recovered by hand, because splitting on the last colon rather
than the first quietly renames an account whose own id contains one.

SQL cannot call the rule, so `packages/gateway/src/data/source-addressing.ts`
transcribes it once — `sourcePrefixPredicate` for the clause, and
`sourceMatchesAnyPrefix` for the in-memory twin, kept in one file because the
pairing is only checkable by reading them together. The clause escapes its own
`LIKE` pattern (a type containing `_` or `%` otherwise matches ids it does not
name) and is self-bracketing, so a caller can splice it straight after `AND`.

Transcribed per caller instead, the copies drift, and because each is reached by
a different caller no single test shows that they disagree — while a query that
widens where the predicate does not deletes rows nobody named.

- Rule: `packages/types/src/ids.ts` (`sourceIdAddresses`, `sourceTypeOf`, `sourceAccountOf`)
- SQL half: `packages/gateway/src/data/source-addressing.ts`

### An identifier records every source that vouches for it

`person_aliases` is `INSERT OR IGNORE` on `(alias_type, alias, person_id)`, so
its `source_id` column records the **first** source to see an identifier and
cannot record a second. It therefore cannot answer the question a source removal
asks — _does anything still vouch for this?_ — and answering it from that column
destroys identifiers other live sources assert. When one is a person's last
alias, the person goes with it and `document_people` cascades, so documents from
the sources that remain lose their attribution.

`person_alias_assertions` is the ledger that can answer it: one row per
(alias, source). Every writer of an alias goes through `aliasWriter` in
`PersonAliasRepository`, which inserts and vouches as one act — an alias written
without an assertion is invisible to the bookkeeping in the worst direction,
since the first writer is exactly the one nothing else will vouch for. Removal
withdraws this source's assertions and drops only the rows nothing else vouches
for; a contact card that stops carrying an identifier withdraws its own claim the
same way.

- Ledger: `packages/gateway/src/data/repositories/PersonAliasRepository.ts`
- Migration: `packages/gateway/src/data/migration-173-alias-assertions.ts`

### A family's identity is declared, never assembled from an account

A source type's display identity — the name and glyph a client shows when it
groups the corpus by type rather than by account — is declared by the source
itself, through `SourceSyncMeta.family`, and stored in its own `source_family_meta`
row. It is never derived from an account's `sync_state` row: two accounts of one
type legitimately differ, so a family assembled from either is named after
whichever member a scan reaches first. For a source that labels each connection
by institution, that publishes one institution's name and logo as the whole
type's identity.

A phone-hosted source has one account per type, so its account's identity and
its family's are the same pair — which is a reason to declare both, not a reason
to infer one from the other.

- Store: `packages/gateway/src/data/repositories/SourceFamilyMetaRepository.ts`
- Migration: `packages/gateway/src/data/migration-175-source-family-meta.ts`

### Source encapsulation

All logic specific to a particular data source lives inside that source's provider package (`packages/providers/<name>/`). Source-specific knowledge — branching on `sourceType === "gmail"`, unit nouns ("an email" vs. "a file"), URL/deep-link handling, icons, colors, display text, per-source schemas — must not appear in `core/`, `gateway/`, `collector/`, `cli/`, `portal/`, or `ios/` outside the provider. The `defineSource()` descriptor is the contract: if a consumer needs a piece of source-specific data, the source provides it via the descriptor (icon, color, unit noun, deep-link builder, …) and the consumer reads through the registry. Hardcoding source names downstream is a regression — extend the descriptor instead.

Generic abstractions remain fine (routing on `:sourceType`, the source registry iterating over all sources, tests that enumerate sources). Hosted widget clients follow the same rule: a `link-widget` provider declares its CSP origins through `widgetOrigins` and its provider-owned browser module through `widgetRenderer`; the gateway exposes those declarations generically, and shared portal code imports by opaque widget kind instead of naming a vendor SDK.

A write-time ESLint guard (`no-restricted-syntax`, **warn**, in `eslint.config.js`, scoped to the shared packages) flags the moment a `sourceType === "<name>"` branch lands in shared code — catching the most common violation at lint time. It is `warn` (a reviewed exception is occasionally legitimate, and the lint lane stays green on warns), but every new hit shows up in PR annotations to justify or refactor. The pattern for a real need is the `selfIdentity` hook on the source descriptor: the source declares how its account id maps to its self LID alias, each collector pushes the hooks of the sources it hosts on boot and on every source add, the gateway merges them by source type, and `detectSelfFromSourceIds` resolves them generically — instead of the gateway naming specific source types.

- Contract surface: `packages/source-sdk/src/define-source.ts`
- A daily audit routine flags the previous day's merges and opens one tracking issue per violation.

### Compose agent instructions from canonical modules

Retrieval policy shared by more than one reasoning surface lives in
`packages/agent/src/instructions/`, not in a final system prompt, MCP adapter,
or plugin skill. Runtime surfaces compose those modules with their own trust and
capability boundaries. Dynamic source and analytics context is rendered at the
gateway boundary; it is never baked into a static plugin.

When a host requires a static skill file, generate it from the canonical module
and keep a byte-for-byte drift test beside the skill. The generated file is a
distribution snapshot, not a second source of truth. Never share a
surface-specific assurance across trust boundaries—for example, the built-in
local-sandbox claim must not appear in Direct instructions sent to a remote
model.

- Canonical module: `packages/agent/src/instructions/read-only-retrieval.ts`
- Runtime composition: `packages/gateway/src/agent/system-prompt.ts`,
  `packages/gateway/src/mcp/direct-server.ts`
- Static generator: `scripts/generate-omnesis-direct-skill.ts`

### One OAuth-protected MCP resource

The gateway-hosted `/mcp` Streamable HTTP resource is the only standard MCP
surface. Its server definitions live under `packages/gateway/src/mcp/`, and
their tool callbacks re-enter the existing transport-neutral Answer release
and Direct admission/execution boundaries. This keeps release provenance,
limits, cancellation, sanitisation, and audit consistent across transports.

Every external MCP request authenticates as a principal credential. A
principal is one user-facing connection and holds exactly one live Access
Grant, whose capabilities determine whether the connection exposes Answer,
Direct, Notes, or a combination; the URL never selects authority. Every live grant
has an `access_grants.level_id` and holds exactly its access level's
capabilities: a level edit rewrites every member grant in the same writer
transaction, through the grant-edit path (revision bump and `grant-updated`
audit), so member tokens are fenced together. Approval never joins principals
or levels by OAuth client id or name. Only an explicit replace-connection selection issues a
credential on an existing grant, and activating that credential revokes the
grant's other credentials. Operational device tokens do
not grant MCP reads. A paired OpenClaw or Hermes device may receive an
identifier-only completion wake. Retrieving an ordinary chat answer still
requires the integration's OAuth principal credential and current Access Grant.
A Watch firing answer instead belongs to the approved subscription. During an
active completion commit, `GET /subscriptions/answer-completions/:deliveryId`
uses the installation's current `subscriptions:receive` credential to retrieve
only that delivery's exact terminal task. The writer revalidates the device,
credential, commit lease, task/firing binding, subscription revision, grant,
workflow, evidence and privacy policy before recording egress. This does not
renew the firing's short-lived asking token or authorize another question;
approval can outlast that token while the subscription's actual authority must
still be active. Neither transport falls back to the other's credentials.

Do not add a stdio bridge, static bearer-token profile, separate capability
endpoint, or client-side copy of the tool inventory. Supported clients connect
directly over HTTP and implement OAuth. Host-specific packages may provide
skills or declare the remote URL, but authorization always happens at the
Gateway and capability always comes from the grant.

The access ledger has one security guarantee: no successful corpus result is
released until its principal, grant revision, credential, capability, tool,
source mode, and outcome are durably written. Refused, failed, timed-out, and
cancelled calls release no corpus data; their audit rows are diagnostic and
best effort if the shared writer is unavailable. Do not describe the ledger as
an exhaustive request log unless a durable failure spool is added.

- Canonical servers: `packages/gateway/src/mcp/`
- HTTP transport and grant enforcement: `packages/gateway/src/http/routes/mcp-streamable.ts`
- OAuth and access model: `packages/gateway/src/access/`

### `// PARITY:<key>` for cross-surface mirrored constants

A handful of constants must hold **identical across the three agent-transcript clients** — the web portal, iOS, and Android — or the UI visibly desyncs (the ephemeral rolling-slot cards' reveal / hold / fade / min-visible timings). Each client carries its own copy in its native unit. The parity guard makes a missed mirror reddable mechanically instead of relying on "mirror this number on iOS/Android" comments.

The convention: at each client's **single canonical declaration** of a shared numeric value, place a trailing `// PARITY:<key>` comment on the same line as the literal, e.g. `const EPHEMERAL_REVEAL_MS = 350; // PARITY:ephemeral-reveal-ms`. Use it for mirrored UI timing/caps and numeric protocol versions. The keys + canonical values + the surfaces that must carry each live in `scripts/parity-constants.json` (the single source of truth, with per-surface units). `scripts/check-parity.mjs` extracts the **actual literal adjacent to each marker** (not just the table), normalises by unit, and fails loud on a value divergence, a missing marker in a surface that should carry the key, a marker naming an unknown key, or a duplicate marker — so the guard can't silently pass on a typo'd or dropped marker.

To change a shared constant: edit the literal in **all three** source files **and** the canonical value in `scripts/parity-constants.json` in the same commit, or the guard reddens.

- Guard + table: `scripts/check-parity.mjs`, `scripts/parity-constants.json`; standing test `scripts/check-parity.test.mjs`

### Runtime model health belongs to the capability assignment

Record model-call outcomes through `InferenceHealth`, including streamed terminal
failures and failures delivered after session admission. Capture the assignment's
call factory before asynchronous provider loading or probing, and retain that
factory with workers and providers so late results cannot affect a replacement.
Record streamed terminal outcomes before yielding them: a consumer may stop at
that event without resuming the generator.

The recorder retains the three newest failed logical requests and ignores
cancellation. A successful request removes failure evidence from earlier requests,
preserving failures from later requests that overlap it. Relevant configuration
changes clear the old assignment's evidence. Counts are bounded lower bounds. Warnings persist as bounded, content-free metadata: fixed error
categories and descriptions, counts, timestamps and assignment identifiers. Never
retain provider bodies, prompts, credentials or arbitrary exception text here.
Clients explain the warning beside the capability picker; navigation only marks
Models as needing attention and links to it.

- Canonical recorder: `packages/gateway/src/inference/model-health.ts`
- Safe classification: `packages/gateway/src/inference/model-health-errors.ts`

### Navigation marks; the surface that owns the subject explains

A navigation menu — the iOS and Android drawers, the portal's sidebar — lists destinations and flags the ones needing attention with one shared affordance: an amber warning triangle, always carrying a caller-supplied accessibility label. It never renders a sentence of diagnostics. Chrome has no room to say what a message is about, and no control to act on it, so a backend error parked there reads as a fault with no owner.

What is wrong and the control that repairs it belong together, on the surface that owns the subject. A capability whose model cannot run is stated on Settings → Models beside its picker, and on the portal's Cognition tab; the flagged menu entry routes there instead of quoting the backend in the menu. A page-level fetch failure is a different case and keeps its own treatment — `GatewayErrorView` on both clients, which classifies the error into a titled, actionable state rather than printing the raw one.

Two consequences worth stating, because they are where this gets violated:

- **A prose `reason` on the wire is addressed to a surface that can act on it.** Clients that only navigate read the booleans instead. A gate must therefore publish enough booleans to tell "this install asked for the feature and it is broken" apart from "this install merely previews it" — otherwise the client either guesses or shows a permanent false alarm on every demo gateway. `BriefsFeatureStatus.enabled` exists for exactly that.
- **Derive the menu's state into a typed value next to the DTO, not into a branch in the view.** It keeps the blocked states distinguishable under test in the sim-less lane, where a view is not reachable.

- Examples: `ios/Sources/Omnesis/UI/MainMenuDrawer.swift` and `android/app/src/main/kotlin/dev/omnesis/android/ui/home/MainMenuDrawer.kt` (the queued-notes warning), `packages/gateway/src/brain/feature-gate.ts` (`BriefsFeatureStatus`)

### Source setup prose shares the conversation renderer

Provider credential steps, authentication instructions and source-setting help
render through `packages/gateway/portal/js/components/setup-markdown.js`.
It uses the shared sanitized Markdown and copy controls from agent conversations.
Put substantial exact values the operator pastes elsewhere in backticks; keep
simple words and example names such as localhost or Omnesis in plain text. HTTP(S) URLs,
including code spans, are clickable in setup prose; other code values stay text.
Keep input labels short and put explanations in the source-owned `help` field.

### Portal tables share one vocabulary

Every tabular listing in the portal is built from the same primitives rather than a class family of its own: `.portal-table` inside `.portal-table-wrap`, with `.portal-table-name` for the row's subject — styled identically whether it opens a route or a dialog, so the two never read as different kinds of thing — `.portal-table-sub` for the identifiers and pills belonging to that name, `.portal-table-num` for right-aligned tabular figures, `.portal-table-actions-col` for the collapsing trailing column, and `.portal-pill` with `-muted` / `-accent` / `-warning` for a one-word label on a row.

Minting a per-view `.<feature>-num` is the regression this exists to prevent: three tables drifting apart is how a numeric column ends up right-aligned on one page and left-aligned on another. A view keeps a class of its own only for genuinely local geometry — a column width, a `white-space` rule, a cap on the table's width — and scopes it through `.portal-table` (`.portal-table.access-policy-table td`) so a declaration later added to a shared rule cannot win over it on source order.

Nothing in the test suite loads the stylesheet, so a rename is only half-checked by tests: they catch a view that stopped naming a shared class, never a stylesheet that stopped defining one. The other half is the screenshot loop.

- Examples: `packages/gateway/portal/js/views/sweeps.js` (the reference table), `packages/gateway/portal/js/views/policies/policy-library.js`, `packages/gateway/portal/js/views/policies/policy.js`

### Nested subscription-runtime inference owns independent capacity

Codex and Claude Code capability roles each share one runtime service per
backend. Single-shot completions use `AgentTurnCompleter`, a fresh tool-free
agent turn; `AgentTurnOcr` sends inline images through the same adapter. An
inference turn consumes only the final answer, never progress commentary. Every
loader respects `allowRemoteInference`, and cached provider signatures include it.

Agent tools can request another model turn before their own turn completes, and
that nested call must never queue behind its caller's occupied capacity: the
caller holds a slot while it waits, so sharing it could deadlock.

- **Codex.** The runtime supervisor binds the parent lease at each tool
  invocation, routes nested turns to a separate bounded pool per depth, and
  admits active descendants while a runtime generation drains. Disposal and auth
  reconciliation cover every generation pool.
- **Claude Code.** Every turn is its own `claude` process, admitted by
  `ClaudeCodeService` on a semaphore for its lane (`interactive`, `background`,
  `inference`). Each tool invocation runs inside an `AsyncLocalStorage` scope that
  is open only while the tool call is in flight; a turn started inside an open
  scope is nested one level deeper and is admitted on that depth's own semaphore
  (the inference lane's capacity) instead of its lane's. Work a tool merely
  schedules and that starts after the call settles counts as top-level again.
  Depth is capped at the sub-agent nesting cap plus two, beyond which the turn
  fails rather than queues.

- Completion adapter: `packages/gateway/src/inference/agent-turn-completer.ts`
- OCR adapter: `packages/gateway/src/ocr/agent-turn-ocr.ts`
- Codex admission: `packages/gateway/src/models/codex-generation-supervisor.ts`
- Codex capacity and model discovery: `packages/gateway/src/models/codex-runtime-service.ts`
- Claude Code admission and status: `packages/gateway/src/models/claude-code-service.ts`

### `assertNever` for discriminated-union exhaustiveness

Every internal-discriminator switch ends with `default: assertNever(x);` so adding a new variant breaks the build at every switch that hasn't been updated. External-data switches (parsing user/network input) use typed defaults instead — `assertNever` only applies when the type system guarantees a closed union. A union that crosses a wire from a peer that may be newer — what a CLI reads from its gateway is the common case — keeps the compile-time check without the throw: `default: { const _exhaustive: never = x; return <fallback>; }`, rendering the value by its name.

- Helper: `packages/core/src/utils.ts`

### Packaging & runtime duality

The same code runs two ways: as TypeScript source under tsx (dev, source installs) and as compiled `dist/*.js` (published npm packages). Repo manifests stay **src-pointing** (`main`/`types`/`exports`/`bin` → `src/*.ts`, workspace siblings pinned `"*"`); `scripts/release/transform-manifest.mjs` rewrites them to `dist` + the lockstep version at publish-stage time, never in the repo. Two rules keep code working in both modes:

- Any spawn of a sibling worker thread or subprocess goes through `resolveWorkerEntry` / `resolveSubprocessEntry` from `@omnesis/core` — they pick the `.ts`-under-tsx entry in dev and the emitted `.js` sibling when compiled. A hardcoded `new URL("./worker.ts", import.meta.url)` is a regression.
- Every worker thread is an `AddonSafeWorker` from `@omnesis/core/addon-safe-worker`. A thread stopped by `terminate()` or by the process exiting while it loads a native addon aborts the process with `napi_fatal_error`; the class's shared gate makes the stop wait for the load, and `packages/core/src/addon-safe-worker.test.ts` fails on a plain `new Worker(` in product code.
- Module-relative asset paths (the gateway's `portal/`, package.json reads) must resolve from both `src/` and `dist/` — both sit one level below the package root, so `..`-anchored paths are safe.

The standalone agent integration bundles generated `@omnesis/platform` Windows
filesystem helpers under `dist/private-platform`. Release staging and source
archive creation copy the canonical compiled implementation; they do not add a
workspace runtime dependency or duplicate the native implementation. Its source
loader resolves only existing relative TypeScript siblings in that builtin-only
graph. The published archive uses ordinary JavaScript paths.

- Helpers: `packages/core/src/worker-entry.ts`

JavaScript CLI entry points use `nodeCommandInvocation` before `spawn` or
`execFile`: Windows does not execute their shebang, so it invokes the current
Node executable with the entry path as one argument. `resolveNpmInvocation`
resolves npm's JavaScript CLI beside Node or a PATH installation without
executing a Windows batch shim. Pass argument arrays throughout; do not enable
a shell to make a CLI entry executable.

An owned Windows wrapper can exit while native descendants retain its pipes.
Long-lived CLI streams use `spawnWindowsJob`: the kernel assigns the target to a
kill-on-close job during creation, and its retained helper stays alive until all
members exit. Configuration precedes raw stdin, and `jobReady` distinguishes
native creation errors from target exit codes. Bounded probes use `execWindowsJob`
so timeouts, cancellation and output limits stop the entire job and await closure.
`runWindowsJob` adds buffered output and a publication gate before target start.
Finite build and check commands explicitly use `completion: "root"`: after capturing the
root's status, the owner terminates remaining Job members and joins their exit
and output. Streamed commands retain the default tree lifetime.
POSIX paths preserve their native process behavior. A check lane with explicit
cleanup uncertainty retains its own PID for review and refuses another command;
an ordinary joined failure can still report its exit status.

Long-lived child protocols use `spawnOwnedChildProcess` from `@omnesis/core`
when the actor owns a single executable and must join it before replacement.
It exposes independent readiness and physical closure promises, retaining the
whole Windows Job even after the root exits. The actor owns protocol framing,
input grace and restart admission; stdout EOF is never a closure receipt.
Collector authentication and the embedded Tailscale supervisor use this owner.

Synchronous Job calls and native-cache bootstrapping require a fresh parent-only
completion receipt after native cleanup. A helper exit code alone cannot prove
that its children joined. Preserve an own `cleanupFailure` property through
wrappers even when its value is `undefined`; that presence means cleanup remains
unconfirmed. Self-contained filesystem workers have no child tree and use their
separate process-lifetime contract.

Windows native worker initialization shares one monotonic deadline across exact
owner verification, request construction and bootstrap, capped at 30 seconds and
the caller's remaining time. Every stage forwards only what remains; operation
framing and initialization also count against the operation's original deadline.
Cached or inherited verified workers require no new initialization. Before an
operation starts its clock, the first one in a process establishes the owner's
creation time under its own 30-second allowance, because that query is the
process's first Windows PowerShell launch and can spend tens of seconds loading
the engine on a freshly booted machine; a failure there leaves the owner check
to query again inside the shared deadline. When the machine has not yet built
the current worker generation, that first operation also rehearses the
bootstrap through the same runner under another 30-second allowance: the
PowerShell, job-helper and C# compiler work, with nothing kept. A first
bootstrap is mostly reading those files, and on a freshly provisioned VM those
reads alone can outlast the deadline; the rehearsal moves them in front of it.
Its outcome is ignored, and a timeout reports how long it took. General process
probes used by ownership locks retain their independent ten-second cap.

Use `ownedProcessCleanupReceipt` from `@omnesis/platform/owned-process-cleanup`
(re-exported by `@omnesis/core`) to recognize an explicit cleanup marker through
an error's cause chain. The platform subpath keeps this check available during
configuration bootstrap without a dependency on the Core barrel. Check ownership uncertainty before
treating `ENOENT` as absence or `EEXIST` as a concurrent publisher's success:
those filesystem results do not prove that the helper joined. Preserve the cause
when reporting an unreadable private file, and stop before starting a fallback,
retry, or legacy cleanup while the prior operation remains unjoined.

Worker threads that invoke native helpers retain their operation and natural
exit proofs through observation timeouts. A thread's termination does not prove
that its native child joined. Security-audit timeouts remain failed observations
even when the retained work later completes; service shutdown joins that work
before releasing its ownership fence.

Services close admission before joining accepted work. Disposal must retain
in-flight probes and lifecycle operations as well as active turns; a status read
that launches a helper is owned work. Recheck admission after an awaited lookup
before launching another command. A pending cleanup receipt may clear when its
retained proof settles; terminal uncertainty keeps the process and lease for
review.

Updater and continuation launches create `beginUpdateLockChildJoin` against the
actual held lock before starting a child. Its private persisted marker survives
ownership adoption and process exit. Clear that exact scope only after the owned
child and its helpers have joined. A missing receipt, helper death or expired
heartbeat cannot clear it. Pending markers prevent lock retirement and defer
hand-back/release; the waiting holder cannot advance its apply steps. Adopted
children can work, and a nested parent can resume after its own child joins when
the remaining markers belong to its verified return ancestors. Existing process
and apply-group liveness checks still apply.

`terminateChildProcess` remains available for an already-running Windows root;
its `taskkill` tree request requires that root to remain alive and provides no
crash containment. New owned executable launches use kernel jobs instead.

- CLI invocation: `packages/core/src/node-command.ts`
- Kernel ownership and binary streams: `packages/core/src/windows-job.ts`
- Bounded probes: `packages/core/src/windows-job-exec.ts`
- Existing-child shutdown: `packages/core/src/child-termination.ts`

Private Windows key files use `createWindowsPrivateFile` and
`readWindowsPrivateFile`: creation applies a protected DACL before writing secret
bytes, and reads validate the owner, every allow ACE, reparse status and bounded
size on the same open handle. Only the current user, SYSTEM and Administrators
may receive access. POSIX mode bits do not describe Windows ACL confidentiality.

- Private Windows key files: `packages/core/src/windows-private-file.ts`

Permission fixtures use `@omnesis/source-sdk/testing` on owned temporary paths.
`setFixtureMode` stages read/list denial; `setFixtureDirectoryWritable` stages
child creation/publication denial while retaining reads. Restore access in
`finally`. Windows directory `chmod` does not establish these denials, and a
read-denial capability does not justify skipping a write-publication test.

Spawned gateways accept graceful shutdown through an inherited Node parent IPC
channel, using the same coordinator as SIGINT/SIGTERM. Standalone processes add
no listener. This avoids Windows' forceful signal emulation without exposing a
network control endpoint. Harnesses invoke the TypeScript loader in the spawned
Node process so its PID, parent channel and gateway ownership refer to one process.

Check runners and harnesses retain Windows subtree ownership with
`WindowsProcessTree`: observe the original live child, capture creation identities,
refresh while it runs, and retain observed descendants after reparenting. Forced
cleanup opens a native process handle, verifies its creation time, and terminates
through that same handle. Unknown identities never authorize a kill, and an
unavailable process snapshot does not release a check lane.

- Parent control: `packages/core/src/parent-shutdown.ts`
- Birth-aware ownership: `packages/core/src/windows-process-tree.ts`
- Pipeline: `scripts/release/` + `docs/releasing.md`

### A suite's dependency object is checked against its type

A route or service takes a `…Deps` object. Its suite builds one by hand, and
that hand-built object is the single most common place for a silent break: the
type gains a required member, the suite does not, and the suite keeps passing —
until the path that reads the member runs, as a 500, or never, if no case drives
it. It is always the dependency object; fixtures do not have this problem,
because a fixture that is wrong is usually wrong in a way some assertion sees.

Two halves make it visible, and **neither works alone**:

1. **A suite is typechecked.** A package's own tsconfig excludes `*.test.ts` —
   it would otherwise emit the suites into `dist`, which is what gets published
   — so an annotation in a test file is read by nothing, `satisfies` included.
   Each covered package carries a `tsconfig.tests.json` beside its own, and
   `npm run typecheck:tests` discovers and runs **every** one through `scripts/typecheck-tests.mjs` (one CI step), so
   adding the file is the whole of joining. The `include` is every suite and
   the `exclude` is the ones that do not pass yet, so a **new** suite is
   covered from the day it is written. Take a file off that list when you clean
   it; do not add one without saying why.

   Covered today: `gateway`, `watch`, `collector`, `cli`, `agent`,
   `agent-integration`. Where a package's
   suites reach into another package's sources, that package's ambient `.d.ts`
   globs go in `include` too — the suites are compiled from source rather than
   read from a build, so a missing shim fails the lane on somebody else's
   untyped dependency rather than on a suite.

2. **The object is annotated.** Write `} satisfies WatchV2RoutesDeps` on the
   object rather than typing the variable, so the literal keeps its own types
   and the error lands on the object rather than at the call site. Reach for it
   especially where a cast would otherwise defeat the check — a test that
   cannot build a whole server config casts the outer options object, and a
   cast turns off checking for everything inside it.

Prefer one built object per suite, reused with overrides (`{ ...deps, enabled:
() => false }`), over a second hand-written one: a partial copy is a fixture
nothing compares against the type.

Where a dependency genuinely is not exercised, supply a member that throws
rather than omitting it. Omitting is indistinguishable from forgetting; a throw
names the suite that must grow a case the day something reaches it.

- Config: `packages/gateway/tsconfig.tests.json`
- Example: `packages/gateway/src/http/routes/watch.test.ts`

---

### Spawned E2E gateways declare their feature mode

The synthetic provider fixtures and the gateway feature surface are separate
concerns. `synth-env.ts` selects synthetic providers in the Vitest process, but
it must not decide what the spawned gateway exposes. Every
`SyntheticE2EHarness` construction names one `gatewayMode`: `stable`
(`OMNESIS_SYNTHETIC=0`, `OMNESIS_EXPERIMENTAL=0`), `experimental` (`0`, `1`),
`synthetic` (`1`, `0`), or `synthetic-experimental` (`1`, `1`). The harness
writes both flags after all inherited environment values. A truth-table test
pins the exact tuple; the booted gateway's `/health` response separately checks
whether gated surfaces are visible, which is the only mode signal it exposes.

Choose the narrowest surface the suite proves. A stable suite that passes only
because synthetic mode makes experimental routes visible is a false positive.
When one suite proves a mode transition, use `restartGateway({ gatewayMode })`
so the transition is explicit and restored in `finally`.

- Contract and enforcement: `packages/collector/src/e2e/synth-harness.ts`
- Truth-table tests: `packages/collector/src/e2e/synth-harness.test.ts`

---

### Developer checks share admission and process supervision

Route full test lanes, typechecking and other heavy developer checks through
`scripts/run-check.mjs`. It delegates host admission to an optional local adapter;
focused units keep a bounded worker budget. Keep host priorities and capacity
policy outside the public repository. Child commands use
`scripts/lib/check-process.mjs` so cancellation waits for descendants before
releasing capacity. Append progress reporting without replacing a caller's
reporter policy. See `docs/agent-gotchas.md` for the adapter and command contracts.

### Explicit URL attachments survive target arrival order

Documents may attach URLs in `metadata.extra.retainedLinkUrls`. Link extraction
marks matching HTTP(S) body links for retention and adds attached URLs absent
from the editable text. These source-declared edges survive the unresolved-URL
prune until a content representation arrives; ordinary incidental external URLs
still get pruned. Removing an attachment from metadata and re-extracting removes
its retention marker. The existing bounded reader reconciliation and writer
apply paths handle these links.

- Canonical implementation: `packages/gateway/src/domain/RetainedLinkUrls.ts`
- Arrival-order coverage: `packages/gateway/src/domain/RetainedLinkUrls.test.ts`

## Layer 2 — Canonical examples

When you set out to write code that matches one of the patterns above, open the file in the right column and imitate its shape. These are head pointers — re-check before relying on them, since the codebase moves.

| Pattern                            | Canonical example                                                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Developer check admission          | `scripts/run-check.mjs` + `scripts/lib/check-process.mjs`                                                             |
| Native desktop presentation        | `docs/desktop-design-system.md` (foundation files and screen usage)                                                   |
| Portal DOM fixture teardown        | `packages/gateway/portal/js/components/telemetry.test.ts`                                                             |
| File-backed SQLite logic fixtures  | `packages/gateway/src/near-dupes/meta.test.ts`                                                                        |
| `defineSource()` over class        | `packages/providers/things/src/index.ts`                                                                              |
| Façade (data layer)                | `packages/gateway/src/analytics-db.ts`                                                                                |
| Façade (scheduler)                 | `packages/gateway/src/scheduler/scheduler.ts`                                                                         |
| Façade (HTTP routes)               | `packages/gateway/src/http/routes/admin/devices.ts`                                                                   |
| Façade (provider)                  | `packages/providers/apple/src/provider.ts`                                                                            |
| Façade (sync engine)               | `packages/collector/src/sync-engine.ts`                                                                               |
| Subpath exports                    | `packages/core/package.json` (the `exports` block)                                                                    |
| HTTPS + TOFU pinning               | `packages/gateway/src/tls.ts`                                                                                         |
| Secret-store abstraction           | `packages/core/src/secret-store.ts`, `packages/core/src/secret-file.ts`                                               |
| Host update serialization          | `packages/core/src/update-lock.ts` + `packages/cli/src/update/source-launcher.ts`                                     |
| Updater child completion           | `packages/core/src/update-lock-child-join.ts`                                                                         |
| Transient-buffer                   | `packages/providers/whatsapp/src/message-store.ts`                                                                    |
| Canonical local path boundaries    | `packages/source-sdk/src/node-path-boundary.ts`                                                                       |
| Local coding-agent transcripts     | `packages/source-sdk/src/local-agent-sessions.ts` + `packages/providers/pi/src/index.ts`                              |
| Per-source write epochs            | `packages/collector/src/source-sync-runner.ts` + `packages/gateway/src/data/repositories/DocumentRepository.ts`       |
| Routes only call services          | `packages/gateway/src/http/routes/admin/devices.ts` + `packages/gateway/src/http/services/`                           |
| Canonical `ListedDocument`         | `packages/gateway/src/data/document-mappers.ts`                                                                       |
| Typed worker dispatch              | `packages/gateway/src/workers/protocol.ts` + `packages/gateway/src/scheduler/write-ops.ts`                            |
| Typed WS registry                  | `packages/core/src/ws-messages.ts`                                                                                    |
| Negotiated protocol range          | `packages/gateway/src/subscriptions/delivery.ts` (`negotiatedDeliveryProtocol`)                                       |
| Shared text/voice conversation     | `packages/agent/src/session.ts` + `packages/gateway/src/realtime/backend.ts`                                          |
| Snapshot only from a complete read | `packages/source-sdk/src/snapshot.ts` + `packages/providers/apple/src/contacts.ts`                                    |
| Absence marked, not deleted        | `packages/gateway/src/data/repositories/AbsenceRepository.ts`                                                         |
| `omnesisConfigSchema`              | `packages/config/src/config-schema.ts`                                                                                |
| Analytics schema evolution         | `packages/gateway/src/analytics/table-manager.ts` + `packages/providers/notion/src/schema-mapper.ts`                  |
| Temporal projections + annotations | `packages/source-sdk/src/structured-source.ts` + `packages/gateway/src/enrichment/temporal/temporal-query-service.ts` |
| Zod at boundary                    | `packages/gateway/src/http/schemas/admin.ts`                                                                          |
| Validating branded IDs             | `packages/types/src/ids.ts`                                                                                           |
| Numbered, then keyed migrations    | `packages/gateway/src/data/migrations.ts`                                                                             |
| `assertNever`                      | `packages/core/src/utils.ts` (helper); `packages/gateway/src/workers/writer-worker.ts` (call site)                    |
| Packaging & runtime duality        | `packages/core/src/worker-entry.ts` (helpers); `scripts/release/transform-manifest.mjs` (publish)                     |
| Bounded attachment parsing         | `packages/attachments/src/formats/parser.ts` (worker); `formats/office-zip.ts` (decompression)                        |
| Explicit E2E gateway mode          | `packages/collector/src/e2e/synth-harness.ts`                                                                         |

---

Update-lock owner publication holds a filesystem claim before the first owner write.
An explicit native cleanup uncertainty retains that claim and the directory generation,
propagates the original error, and stops heartbeat retries. Further claims in the same
process refuse with the retained error; other processes still observe the physical claim.
An ordinary joined write error releases its claim and preserves ordinary retry behavior.

## Layer 3 — Enforcement

A pattern only survives if review or the toolchain catches its violations. Several of the conventions above are machine-checked (types, ESLint, knip, the parity and privacy guards, CI); the rest are review-enforced. The table below splits them.

### Automated

| Mechanism                          | What it catches                                                                                            | Where                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| TypeScript `strict: true`          | implicit `any`, null/undef misuse, missing return types, exhaustive union checks paired with `assertNever` | `tsconfig.base.json` (extended by every package) |
| `tsc --build` (project references) | type errors across the whole monorepo in one pass                                                          | `npm run typecheck`                              |
| vitest                             | unit + integration coverage                                                                                | `vitest.config.ts`                               |

Also enforced:

- **ESLint** — `eslint.config.js` (flat config; `npm run lint`). Includes a `no-restricted-imports` rule forbidding cross-package _relative_ paths and a `no-restricted-syntax` source-encapsulation guard (warn) flagging `sourceType === "<name>"` branching in the shared packages. Runs in CI and the pre-commit hook.
- **`knip`** — `knip.json` + `.github/workflows/knip.yml` surface unused exports / dead files.
- **Cross-surface parity guard** — `scripts/check-parity.mjs` (`npm run parity:check`) extracts the actual literal at each `// PARITY:<key>` marker across listed surfaces and fails if a mirrored timing/cap or numeric protocol version diverges or a marker went missing. Wired both as a CI step in `ci.yml` and as a standing vitest check (`scripts/check-parity.test.mjs`). See the `// PARITY:<key>` pattern in Layer 1.
- **Snapshot-contract guard** — `packages/source-sdk/src/snapshot-contract.test.ts` walks every file under `packages/providers/` and `packages/source-sdk/` for an actual `presentExternalIds` / `presentIds` emission and fails unless the file is registered in `snapshot-emitters.json` with a sentence saying how completeness is guaranteed. It cannot judge whether the discipline is correct — no static check can — but it guarantees no snapshot emission exists that nobody has thought about, and hands the reviewer the claim to check. The semantic half is `SnapshotEnumeration` and the spawned-gateway sweep in `packages/collector/src/e2e/snapshot-absence.e2e.test.ts`.
- **Privacy guard** — `scripts/pii-scan.mjs` scans staged diffs, commit messages, and the full tracked tree (`npm run privacy:scan`) for real-looking emails, phone numbers, private/tailnet IPs, common secret shapes, and full-name candidates in high-risk fixture/test paths. Existing reviewed fixture values live in `privacy/pii-allowlist.json`; identity entries are path-scoped so a value reviewed in one fixture cannot bless the same value elsewhere. New values must be invented and added deliberately in the same PR. CI runs the full-tree scan as the first gate of every run.
- **Test-stability guard** — `scripts/test-stability.mjs` (`npm run test-stability:check`; pre-push, the global guards and the pull-request privacy job) compares each changed test file with its version on the base branch and fails when it gained an upper bound on elapsed time, a fixed sleep, a fixed path created under `/tmp` or a fixed listening port. `docs/writing-stable-tests.md` explains each rule and what to write instead.
- **CI** — `.github/workflows/full-validation.yml` uses GitHub-hosted runners. Every push to `main` runs all Linux lanes and keeps its own commit-keyed run; newer pushes do not replace it. Full sweeps include macOS at 01:17 and 13:17 UTC. Manual dispatch defaults to `lanes=all`; `lanes=linux` runs only Linux and is used by Dependabot after its merges. A newer push to a pull request cancels that pull request's older run. On a pull request, a `scope` job (`scripts/nx/ci-scope.mjs`) runs only the lanes the change affects: the Node lanes follow the Nx affected plan of its merge commit (the affected projects' unit suites and typechecks, format and lint of the changed files, and the E2E files of the selected behavioral bundles, re-sharded), the Android lane runs when that plan selects an Android bundle, and the native, install, Docker, harness and security lanes follow path rules for what each covers. A shared input (lockfile, manifests, root configs, workflows, `packages/core`, the check runners and planner), an unsupported path or a planner failure runs every Linux lane, and a change most projects depend on runs the whole-repository unit suite and typechecks. The macOS lanes (`MACOS_LANES` in the planner: the macOS Node lane, the Swift linters, iOS, the Android screenshot goldens, the Mac installer scenarios) run on a pull request only for the paths they cover, never for a shared input or a planner failure that still knows the changed files, because GitHub lends the repository only a few macOS runners at a time — except that iOS also runs when the plan selects an iOS bundle for a gateway wire path the app decodes. The macOS desktop lane runs on arm64 alone outside the full sweeps: its x64 macOS job runs only in the scheduled and all-lanes manual runs (the scope's `desktop_x64`), so an x64-only break shows at the next sweep. The verdict accepts a skipped lane only when its scope switch is explicitly false. It calls the reusable lane workflows (`ci.yml` for Node, plus the native, install, Docker, harness and security lanes) at one exact revision, gates every Node job behind the privacy scan, and ends in one `verdict` job. Pull-request runs use the plain `pull_request` trigger — read-only token, no secrets. The README badge reads `ci-status.yml`: the newest completed full sweep must pass, along with the newest completed Linux-only run if it is newer; cancelled and skipped runs are ignored. A red `main` is not a blanket merge freeze: a PR with green required current-head checks may merge when failed jobs are diagnosed as unrelated, evidence and active repair ownership are recorded, and the PR neither causes nor worsens the failure. Related or unclassified failures still need investigation, required PR checks are never bypassed, and the monitoring owner must keep fixing `main` independently of unrelated delivery. Release validation requires a scheduled or all-lanes manual run to pass at the exact tagged commit; Linux-only success cannot authorize a release.
- **Windows runtime CI** — `.github/workflows/windows.yml` runs focused portability units and real gateway/collector smoke tests on every pull request. A daily 04:43 UTC sweep runs every source and test typecheck, the complete runtime unit and adapter suites, two spawned-gateway E2E shards with the real reference embedder, and the full portal suite on GitHub-hosted Windows runners. Manual dispatch defaults to the full sweep and can select a failing lane for diagnosis. Only installer and install-shell suites are excluded, with explicit reasons in `scripts/ci/windows-checks.mjs`; a shell-based runtime fixture must be ported rather than excluded.
- **Pre-commit / commit-msg / pre-push hooks** — Lefthook (`lefthook.yml`) runs a license-header check, eslint, prettier, and the PII scan pre-commit; strips AI co-author trailers and scans the message on commit-msg; and runs the bounded format and privacy checks on pre-push. Whole-program typecheck, lint, tests, and dead-code analysis stay in the explicit final-validation and CI lanes so a push does not repeat queue-backed work after the required validation has passed.

Known state, not a guard:

- **No coverage thresholds** — `test:coverage` runs vitest with coverage, but the config sets no `coverage.thresholds`, so coverage is reported, not enforced.

If you wire any of these up, update this section in the same PR.

### Convention-only (review-enforced)

Every rule below is documented but not machine-checked. Reviewers are expected to catch violations:

| Convention                                                                                                                                                                                                | Documented at                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| No `console.log/warn/error` outside the logger module                                                                                                                                                     | `CLAUDE.md` → "Code style"                                                      |
| No cross-package relative imports (use `@omnesis/core` etc.)                                                                                                                                              | `CLAUDE.md` → "Code style"                                                      |
| No `any` except in test mocks                                                                                                                                                                             | `CLAUDE.md` → "Code style"                                                      |
| Logger style: one-line template literals, no `{ key: val }` data blobs                                                                                                                                    | `CLAUDE.md` → "Code style"                                                      |
| `assertNever` at every internal-union switch                                                                                                                                                              | this doc + `packages/core/src/utils.ts` JSDoc                                   |
| Routes only call services (no DB / writer-queue / scheduler in routes)                                                                                                                                    | this doc                                                                        |
| Portal tables use the shared `.portal-table-*` / `.portal-pill` primitives                                                                                                                                | this doc                                                                        |
| Tests are mandatory for every fix/feature                                                                                                                                                                 | `CLAUDE.md` → "Tests are mandatory"                                             |
| Doc updates land in the same PR as the code change — public docs are hand-written static pages under `website/docs/` (published at https://omnesis.dev/docs); there is no generated-docs CI gate          | `CLAUDE.md` → "Documentation maintenance"                                       |
| Migrations are kept permanently (obsolete steps are tombstoned, never removed); new ones are keyed and converge in any released order                                                                     | `CLAUDE.md` → "Database migrations" + `packages/gateway/src/data/migrations.ts` |
| When you establish a new architectural pattern, add it to this doc                                                                                                                                        | this doc                                                                        |
| A suite's hand-built dependency object carries `satisfies <Deps>`, and the suite is in the test typecheck lane                                                                                            | this doc Layer 1 + `packages/gateway/tsconfig.tests.json`                       |
| Every `SyntheticE2EHarness` construction names the narrowest `gatewayMode` its suite requires                                                                                                             | this doc Layer 1 + `packages/collector/src/e2e/synth-harness.ts`                |
| Source encapsulation — no bespoke source logic outside `packages/providers/<name>/`                                                                                                                       | `CLAUDE.md` → "Source encapsulation" + this doc Layer 1                         |
| A new or changed source passes the `source-review` skill — the complete source contract as a checklist, including the obligations no test enforces (icon, event profile, people, URLs, multi-device mode) | `.agents/skills/source-review/SKILL.md` + `website/docs/building-sources.html`  |
| `credentialState()` answers from the stored credential, never from a live request                                                                                                                         | this doc Layer 1 + `packages/source-sdk/src/define-source.ts` JSDoc             |
| Navigation menus mark, never explain — diagnostics live on the surface that owns the subject                                                                                                              | this doc Layer 1                                                                |
| A separately deployed wire contract advertises a version range; no schema pins a single literal                                                                                                           | this doc Layer 1                                                                |

### Source-owned evidence authority

Gateway-internal sources with mixed human and generated material register an
explicit evidence policy in `packages/gateway/src/sources/evidence-authority.ts`.
Trusted source writers seal speaker ranges against exact body identity; ordinary
collector metadata or rendered labels cannot mint those ranges. Shared factual
consumers ask the registry and fail closed when a required projection is missing.
They preserve attributed speech as indivisible witnesses and never expand a
partial read. The semantic `evidenceAuthority` metadata digest participates in
normal Knowledge source invalidation; its value alone does not grant authority.

### Omnesis Lab is runtime state, separate from configuration

Brain, Tasks, Watches and Real-time calling read their live opt-ins through `labFeatureEnabled(db, id)`.
Persisted choices use the single writer and are advertised by `/status`; settings only
control feature behavior. Agent tool discovery, prompts, context reads, invocation admission,
and background producers must all respect the matching feature flag. Task automation
requires both Brain and Tasks. Preserve cleanup and evidence invalidation when a feature
is disabled. The canonical names, descriptions and original SVGs live in
`packages/gateway/src/lab/catalog.ts` and are served to every client by `/admin/lab`.

### Test jobs cannot resolve production service names

Every CI test job invokes `scripts/ci/production-network.sh isolate` before tests
and `verify` even after a test fails. Windows uses a loopback DNS proxy for native
and direct resolvers, records protected questions, and blocks and audits attempts
to bypass it with external DNS. The isolation step proves a blocked bypass before
recording its baseline. The proxy remains available through runner post-job
reporting and belongs to the disposable hosted VM, rather than to one test command.
These scripts are CI infrastructure; they are not application setup commands.
