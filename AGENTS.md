# Omnesis

Index and search your entire digital life. Fully local, fully private.

`AGENTS.md` is the **agent contract** for working in this repo; `CLAUDE.md` is a symlink to it. It is kept intentionally short. The public docs (under `website/docs/`) are deliberately concise and user-facing; for architectural or behavioral detail, **read the code** — it is the only complete reference.

## Shared agent skills

Repository workflows live in `.agents/skills/<name>/SKILL.md`. Codex discovers
these directly; `.claude/skills/<name>` contains relative directory symlinks to
the same folders for Claude Code. Edit only the canonical files; do not add
copies under `.claude/commands/` or `.claude/skills/`.

Invoke a skill as `$skill-name` in Codex or `/skill-name` in Claude Code. The
shared workflows are `omnesis-review`, `source-review`, `dev-annotations`,
`latency-watch`, `flaky-watch`, `surface-watch`, and `release-candidate`. Use `release-candidate`
to freeze a main commit, audit and qualify a release branch while main advances.
Agent-specific scheduling and delegation behavior is described inside the relevant skill.

## Where to read what

All paths below are local files. Use `Read` (or `Grep` to find the right page), not URLs.

| Topic                                                                                                                                                        | Where                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| Historical upgrade CI, mixed-version coverage and exact-commit release gate                                                                                  | `docs/upgrade-compatibility.md`     |
| Release preparation, frozen candidates, patch branches and publication                                                                                       | `docs/releasing.md`                 |
| Engineering conventions (façade splits, defineSource, zod-at-boundary, …) — read first when establishing or imitating a pattern                              | `docs/conventions.md`               |
| iOS-specific agent rules (XcodeGen, device deploy, SwiftUI preview + snapshot self-critique loop, TestFlight) — read before editing anything in `ios/`       | `ios/AGENTS.md` (= `ios/CLAUDE.md`) |
| Public docs — what users see; update alongside behavior changes (see § Documentation maintenance)                                                            | `website/docs/`                     |
| Main-thread stalls — the 50 ms rule, the sanctioned fixes, and finding a culprit with the stall log, `/admin/stalls` and flight-recorder profiles            | `docs/stall-investigation.md`       |
| Search quality — a public multilingual benchmark run through the real engine; measure any change to tokenization, query compilation or ranking with it       | `evals/search/README.md`            |
| Privacy review — policies in any wording paired with written answers, run through the real answer service; measure any change to the reviewer prompt with it | `evals/privacy/README.md`           |
| Which journeys belong in which application (portal, phones, desktop), and the check that a change reached them all                                           | `surfaces/README.md`                |
| Interface language — catalogs, `t()`, plurals, date/number formatting, the hardcoded-text ratchet and the EN→IT glossary                                     | `docs/i18n.md`                      |
| Architecture, per-source detail, HTTP API, config knobs                                                                                                      | the code (repo map below)           |

The repo at a glance:

```
packages/core/         shared types, branded IDs, define-source helpers, people-utils, attachments, the shared doctor health check (`@omnesis/core/doctor`)
packages/config/       config schema (omnesisConfigSchema, zod validators, defaults)
packages/attachments/ shared file, PDF, OCR and transcription extraction for source attachments and shared notes
packages/gateway-client/ shared HTTP + WS GatewayClient implementation (HttpGatewayClient, GatewayWsClient) — extracted from collector
packages/gateway/      HTTP server, SQLite store, indexer, scheduler, search, analytics-db (src/index.ts qualifies Node before configuration, src/bootstrap.ts owns early HTTPS startup, and src/runtime.ts composes services)
packages/collector/    sync engine, source manager, auth subprocess
packages/cli/          unified `omnesis` CLI — read commands hit /search, /documents, /analytics, /status, /whoami; admin commands hit /admin/*; also hosts the daemons (`gateway serve` / `collector run`) and the `service`/`update`/`uninstall` lifecycle commands (`uninstall` discovers an install from disk in `src/uninstall/`)
packages/providers/*   one package per provider (google, apple, notion, whatsapp, …)
packages/tailnet-helper/ the Go program a gateway runs, once its owner turns on its own Tailscale device, to join its owner's Tailscale network as its own device and forward tailnet and public-address requests to a private socket; the gateway side is `packages/gateway/src/tailscale-embed/`; build it with `npm run tailnet-helper:build`
packages/watch/     the Watch V2 DSL, validator, runtime and compiler — standalone by contract, imports nothing from the gateway; the gateway hosts it through `packages/gateway/src/watch/`
packages/agent-integration/ shared off-host integration runtime for OpenClaw and Hermes — transcript ingestion, subscription delivery, and scoped management tools
packages/desktop-ui/   every screen of the Linux and Windows applications, as native-neutral nodes (read its `AGENTS.md`); `omnesis desktop ui` serves it
desktop/               the native Linux (GTK 4) and Windows (WinUI 3) applications in C#, their end-to-end journeys, and `parity/`, which keeps them and macOS the same
extension/             Chrome MV3 browser-capture extension — pairs as a `browser` device with a `write:web` token and pushes visited pages to the gateway-hosted `web` source; experimental Tell Omnesis notes and Find search require gateway `OMNESIS_EXPERIMENTAL=1` and use separately issued create-only and read credentials with independent capability discovery; store listing and privacy declarations under `extension/store/`, packaging in `extension/scripts/` (see docs/releasing.md); `extension/src/safari` is the same capture code built for Safari on iPhone, where it reaches the gateway only through the app (`npm --prefix extension run build:safari` writes the committed bundle under `ios/Sources/OmnesisSafariExtension/Resources/`)
scripts/runtime/       assemble the compiled runtime and qualify installed gateways and collectors
scripts/distribution/  package those archives for npm, Homebrew and Debian. Keep user setup in packages/cli/src/setup and scripts/install.sh.
scripts/release/       publish pipeline — stage packages, transform src-pointing manifests to dist at publish time (see docs/releasing.md)
ios/                   native iPhone app — pairs with the gateway, hosts Apple Health; embeds the Safari extension that captures pages read in Safari
desktop/src/Omnesis.Desktop.MacOS/    experimental native macOS app — read desktop/src/Omnesis.Desktop.MacOS/AGENTS.md; portable managed lifecycle lives in packages/cli/src/desktop/, architecture in docs/desktop.md
signin-page/           static page at signin.omnesis.app where a provider can return a browser that is not on the collector's computer; it passes the return on to the gateway that began the sign-in (rules shared with every client in `packages/core/src/sign-in-return.ts`, vectors in `wire-fixtures/sign-in-return.json`)
website/               static site Cloudflare publishes to omnesis.dev — landing page, public docs (website/docs/), privacy policy, installer mirror
docs/                  internal design docs, process docs (e.g. issue-labels.md)
```

## Documentation maintenance — your obligation

The public docs are fourteen hand-written static HTML pages under `website/docs/`, published with the landing site at https://omnesis.dev/docs (the `site` workflow builds the site with `scripts/site/build.mjs` and deploys it to Cloudflare on every push to `main` that touches it and on every release tag: the blog, landing and policy pages come from `main`, while `website/docs/` and the installer files are taken from the newest stable release tag, so the live docs describe what the served installer installs; `main`'s docs are published unlinked at `/docs-edge/`, and each docs tree carries a release stamp its chrome shows). `website/docs/docs.css` + `docs.js` carry the shared chrome (design tokens extracted from `website/index.html`); every page embeds the same nav / sidebar / footer, so structural changes must be applied to all pages.

When you change user-visible behavior — defaults, CLI commands, source semantics, setup flows, new or removed features — check the affected page and update it **in the same commit**:

| Page                                 | Covers                                                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `website/docs/index.html`            | what Omnesis is; core concepts (gateway, collector, devices & tokens and scopes, sources, index, people & links, analytics); data layout; help & support |
| `website/docs/install.html`          | installer, Docker, from-source, first run, uninstall                                                                                                     |
| `website/docs/setup.html`            | portal, certificates & remote access, collector / iOS / Android / browser-extension setup, devices, tokens, repair                                       |
| `website/docs/search.html`           | search pipeline and syntax, CLI query commands, delete, SQL analytics                                                                                    |
| `website/docs/agent.html`            | built-in agent, memory, conversations, model assignment, standing instructions                                                                           |
| `website/docs/connect.html`          | external agents: access levels, privacy policy, audit, answer API, bring-your-own-agent (MCP), OpenClaw and Hermes                                       |
| `website/docs/apps.html`             | getting the apps, Mac and mobile-app usage, phone-only sources                                                                                           |
| `website/docs/notifications.html`    | what sends a notification, private delivery, direct APNs/FCM setup, push status and repair                                                               |
| `website/docs/operating.html`        | services, monitoring (status/doctor/logs), config, models, troubleshooting, CLI at a glance                                                              |
| `website/docs/security.html`         | encryption at rest & keyring, security posture, hardened gateway, TLS lifecycle                                                                          |
| `website/docs/updating.html`         | backup, restore & export, update (single host, fleet, Docker), source-install migration, version compatibility                                           |
| `website/docs/sources.html`          | available source list (experimental sources labelled) + the data each contributes; managing sources; sources on several devices                          |
| `website/docs/building-sources.html` | the source developer contract                                                                                                                            |
| `website/docs/experimental.html`     | experimental-mode gate; Brain and Watch operator guidance                                                                                                |

Authoring rules for these pages:

- **Keep experimental features contained.** Stable pages must not present gated behavior as generally available. Experimental operator guidance belongs only on the dedicated `/docs/experimental` page, must lead with the `OMNESIS_EXPERIMENTAL=1` gate, and must label the behavior unstable. The one exception is experimental sources: they are listed in the `/docs/sources` catalogue, each clearly labelled experimental together with the gate that offers it. When a feature graduates, move its documentation into the relevant stable page as part of graduation.
- **No images.** Terminal interactions use the `.term` component; diagrams are ASCII in a `.term` `<pre>` or plain HTML/CSS.
- Links between docs pages are page-relative and extensionless (`install`, `setup#certificates`, `./` for the overview), so the same pages serve at `/docs/` and `/docs-edge/`; Cloudflare serves `install.html` at `install`. Links to the rest of the site stay root-absolute (`/blog/`, `/privacy`). The site build fails on a link that does not resolve.
- Voice: technical, precise, calm; no marketing adjectives, dated or release-status markers, or issue numbers. The required unstable warning on the Experimental page is the exception. Example data is always fictional (see § Privacy).
- `website/mobile-privacy-policy.html` is the iOS/Android privacy policy. Keep the legacy `/privacy-policy` redirect until every mobile-store listing uses `/mobile-privacy-policy`.

## Source encapsulation

All logic specific to a particular data source lives inside that source's provider package (`packages/providers/<name>/`). No bespoke source-specific code in `core/`, `gateway/`, `collector/`, `cli/`, `portal/`, or `ios/` outside the provider. This includes:

- Branching on a specific source name (e.g. `if (sourceType === "gmail")` in shared code).
- Source-specific unit nouns ("an email" vs. "a file" vs. "a message") hardcoded in shared UI/CLI.
- Source-specific URL handling — deep-link construction, canonicalization, parsing.
- Source-specific display — icons, colors, text strings — in portal or iOS.
- Source-specific schemas, validation, or normalization in shared code.

The `defineSource()` descriptor is the contract. If a consumer needs a piece of source-specific data, the source exposes it via the descriptor (unit noun, icon, color, deep-link builder, …) and consumers read through the registry. If something is missing from the contract, extend the contract — don't hardcode the source name downstream.

Generic abstractions are fine: routing on `:sourceType` as a path parameter, the source registry iterating over all sources, tests that legitimately enumerate sources.

A daily Claude Code routine audits the previous day's commits and opens one GitHub issue per violation, assigned to the user.

## Experimental features

Ship not-yet-battle-tested work in the tree but gate it so it cannot surprise an operator. `OMNESIS_EXPERIMENTAL` reveals **Settings → Omnesis Lab** on the portal and native apps. Brain, Tasks, Watches, Recordings, Real-time calling, and Image Understanding require independent persisted Lab opt-ins; the environment flag alone never enables them on a fresh install. Gateway `GET /status` advertises effective flags as `lab.{brain,tasks,watches,recordings,realtimeCalling,imageUnderstanding}`. Lab choices are internal database state, separate from feature settings. Existing task history, existing watches, an assigned background-agent model, and a recorded conversation preserve the corresponding opt-in during upgrade. Explicit opt-outs survive restart and disabling experimental mode.

The Brain processes data autonomously in the background and uses the internal `background-agent` model role. Chat and the bounded Tell Omnesis note agent use the ordinary `agent` role independently. Tasks can run without the Brain (manual changes and user-requested task tools); background task suggestions and updates require both. When Tasks is disabled, agent prompts, tools, task context, and background task producers omit it. Watches and Real-time calling run independently of the Brain. Privacy review, Brain agent, entailment verification, Watch compiler and Watch judge follow `agent` when their own assignment is absent or null. Inheritance never enables a Lab feature. The compiler capability is visible only while Watches is enabled. Watch classifications use the `decision` role. Watch judgements and read-only investigations use `watch-judge`, independently of the Brain. Real-time calling defaults off even with an existing speech model assignment; only its effective Lab opt-in exposes the speech-to-speech model capability and call entry point. Both iOS apps use Apple audio APIs and secure WebSockets through the gateway, without linking WebRTC. With Image Understanding off, the gateway behaves as if it had none of it: the `image-embedder` and `image-captioner` roles, their routes, settings and search options are absent, stored captions and copies of pictures are not served, collectors are lent no `host.pictures`, and agent prompts and tools do not mention pictures; every client shows its picture surfaces only when `lab.imageUnderstanding` is true. Nothing is deleted when it is switched off, and switching needs no restart. Settings → Sweeps and Debug → Brain require the Brain opt-in; old `/portal/debug/cognition` links remain compatible.

Other experimental surfaces retain their existing environment gate. A source may declare `experimental: true` to gate its discovery; sources without that marker do not require experimental mode. Code reads `experimentalEnabled()` from `@omnesis/core`, or `experimentalVisible()` for synthetic demo discovery. Stable privacy, MCP Answer/Direct, interactive memory, note processing, voice ask, quick capture, and evidence invalidation remain independent of the Brain. Public experimental guidance belongs in `website/docs/experimental.html`; detailed operator references live in `docs/brain.md`, `docs/watch-runtime.md`, and `docs/sweeps.md`.

## Managed installations

A program that launches the gateway (the Mac app) can declare what it depends on in `managed-installation.json` beside `omnesis.json` (`packages/core/src/managed-installation.ts`). `GET /status` exposes it as `managed: { by, owns }`. The guard refuses per change, not per setting: a new admin action that could revoke, unlink or replace something a manager owns calls `ManagedInstallationService.assert()` with a `ManagedChange` (409 `MANAGED_SETTING`). The portal greys out only that control with `managedReason()`, and the CLI prints the gateway's sentence. Never branch on the desktop app in shared code: extend the declaration's item kinds instead. Whether a process runs inside a managing program's runtime (keychain-only Codex login, no Claude Code login, in-memory TLS key, per-read access checks) is `runsInManagedRuntime()` from `@omnesis/core`: the declaration owns `runtime` and the manager launched the process. Never read `OMNESIS_DESKTOP_MANAGED` anywhere else.

## Developer annotations — a feedback channel from the operator to you

A second, independent gate — `OMNESIS_DEV_MODE` (parsed like `OMNESIS_EXPERIMENTAL`; `devModeEnabled()` from `@omnesis/core`; advertised as `developer` on `GET /status`) — reveals a hidden **developer-annotations** channel. When it is on, the operator can attach a short free-text data-quality note to whatever entity they're looking at (a document, brief, loop, temporal annotation, agent run, …) straight from the portal (a floating ⚑ button) or the mobile apps (shake-to-annotate). These notes are for **you, the engineer — not the Omnesis agent**: the operator uses them to flag inconsistencies without maintaining an offline list of entity IDs.

**Read the open worklist at the start of a session with `omnesis dev-annotations`** (`--json` for machine parsing; `resolve <id>` / `rm <id>` to close one once you've acted on it). Each note carries the target `{type, id}`, a deep link, and a snapshot of what the operator was looking at. The notes live in the `dev_annotations` table; the `/dev/annotations` routes 404 when dev mode is off. Developer annotations remain absent from the public docs.

## Privacy — never use the user's corpus as inspiration

Omnesis indexes the user's personal data: emails, messages, contacts, health metrics, calendar, files. While working in this repo you may see real names, phone numbers, email addresses, addresses, dates, vendors, and private context belonging to the user, their family, friends, and contacts.

**NEVER use any of that as inspiration for example data, mock fixtures, preview content, test inputs, code comments, commit messages, PR descriptions, or anywhere else in the codebase.** That includes paraphrasing — a "Cadeau Massage Élise" voucher fixture inspired by a real WhatsApp thread with the user's sister is just as bad as copying the thread verbatim. The user's family, friends, vendors, and contacts have appeared in real fixtures; that is the kind of leak this rule exists to prevent.

When you need example data, **invent it from scratch**:

- Names: use clearly fictional names not appearing in the user's corpus (e.g. `Maya Reeves`, `Jamie Lopez`, `David Lin`, `Sarah Mendez`). Don't reuse a name you saw in a search result, email, or person merge.
- Emails: use `example.com` / `example.org` / `example.io` (RFC 2606 reserved domains).
- Phone numbers: use `+1 (555) 010-0xxx` (NANP fictional range) or `+44 7700 900xxx` (Ofcom-reserved UK fiction).
- Addresses: use placeholders like `42 Example Street`.
- Vendors / businesses / venues: invent (e.g. `Stellar Sound`, `Studio Northstar`, `Riverside Estate`). Don't reuse a real vendor name you encountered in the user's invoices, contracts, or threads.
- Stories / scenarios: invent generic ones (heart-rate trend, Q4 budget review, marathon entry form). Don't structure a fixture around a personal incident you observed in the data.

If you're uncertain whether something is from the corpus, assume it is and invent fresh. Extending mock files like `ios/Sources/Omnesis/UI/PreviewMocks.swift` is fine; sourcing the content from the user's actual data is not.

This rule applies to every part of the repo: iOS previews, snapshot tests, gateway tests, provider tests, evals fixtures, docs examples, generated content, comments, anything.

## Agent rules

1. **Plan mode default.** Enter plan mode for any non-trivial task (3+ steps or architectural decisions). If something goes sideways, stop and re-plan rather than push through.
2. **Use subagents liberally.** Offload research, exploration, and parallel analysis to keep the main context window clean. One task per subagent for focused execution.
3. **Verify before done.** Never mark a task complete without proving it works. Run tests, check logs, demonstrate correctness. Ask "would a staff engineer approve this?"
4. **Demand elegance for non-trivial changes.** Pause and ask "is there a more elegant way?" Skip for simple, obvious fixes — don't over-engineer.
5. **Autonomous bug fixing.** Given a bug report, fix it. Point at logs, errors, failing tests, then resolve them.
6. **Simplicity first.** Every change as simple as possible. Impact minimal code.
7. **Root causes.** No temporary fixes. Senior-developer standards.
8. **Learn from corrections.** When the user corrects an approach, save the pattern to your memory system (`~/.claude/projects/.../memory/`) so the next session has it. Iterate until the same mistake stops happening.

## Tests are mandatory

Production installation telemetry requires explicit runtime authority. Keep all
test, synthetic, benchmark and development launch paths in non-production mode,
including production-container fixtures. Telemetry tests use injected loopback
transports only; see `TELEMETRY.md` and `docs/conventions.md`.

- **CI runs the lanes a pull request affects, all Linux lanes on every push to
  `main`, and the full suite twice daily or on manual dispatch**, on GitHub-hosted runners (`.github/workflows/full-validation.yml`);
  a newer push to a pull request cancels its older run. A pull request's `scope`
  job (`scripts/nx/ci-scope.mjs`) plans its merge commit with the same Nx affected
  plan as `checks:plan`: the privacy scan, format and lint of the changed files,
  the fast typecheck plus the affected projects' typechecks, and the affected
  projects' unit suites always run; the E2E files of the selected bundles, the
  Playwright portal lane and the embedder lane run when selected; the Android
  lane runs when the plan selects an Android bundle; the native, install,
  Docker, harness and security lanes run when the change touches the paths they
  cover. The lockfile, a package manifest, a root toolchain config, a workflow,
  `packages/core`, the check runners and planner, or an unsupported path run
  every Linux lane. The macOS lanes (the macOS Node lane, the Swift linters and
  iOS, the Android screenshots, the Mac installer) run on a pull request only
  for the paths they cover, never for a shared input: GitHub lends the
  repository a few macOS runners at a time. The one exception is iOS, which also
  runs when the plan selects an iOS bundle for a gateway wire path the app
  decodes. The macOS desktop lane runs on arm64 alone there; its x64 macOS job
  runs only in the full sweeps. Every push to `main` keeps its own Linux run. Full sweeps at
  01:17 and 13:17 UTC include macOS; manual runs default to every lane. A lane a
  pull request skipped can redden the next full sweep if the change broke it. The
  pull request's run on its current head is the gate a change ships on. Before
  the first push, run `npm run checks:plan -- --base origin/main`: it takes
  seconds, changes nothing, and names what the change selects.
  `npm run checks:affected -- --base origin/main` runs that selection locally;
  run it when it will answer sooner than the hosted run, and do not hold a
  green pull request for a local run that is still queued. Nx selects package
  work through the dependency graph and adds declared behavioral E2E/native
  bundles.
  **Red `main` is not a blanket merge freeze.** A pull request may merge with
  green required checks on its current head and normal merge authorization when
  failures on `main` are diagnosed and unrelated to that change, including flaky
  tests and test or CI infrastructure defects. Inspect the failed job and record
  the evidence that the candidate neither causes nor worsens the failure. Retain
  the failed run/test and a named active owner with a tracked issue or repair PR;
  the flake-monitoring workflow must keep converging `main` to green independently
  of unrelated delivery. A green rerun unblocks delivery but does not fix a flake.
  Fix regressions introduced by the candidate in that PR. Confirmed functional
  regressions still need a prompt fix forward or revert by the appropriate owner;
  block changes that cause or worsen them, or whose correctness cannot be
  established because of them, rather than every unrelated PR. Do not bypass the
  candidate's required checks or dismiss an unclassified failure that may affect
  it. An older failure may be stale after a relevant fix; record current validation
  and the fix or transient cause. Queued runs are not failures. Do not
  re-push a green pull request only to rebase it: `main` does not require a
  rebased branch to merge, and a new push cancels its finished run.
- **Checks the narrow loop does not run.** Each of these has failed a pull request whose local tests were green; run the one your change touches before pushing. After editing any test file: `npm run typecheck:tests` (`npm run typecheck` and `typecheck:fast` skip test files). After touching `packages/cloud-relay`: `npm run test:cloud-relay`, which requires every line and branch of each file covered. After adding an `*.e2e.test.ts` file: list it in a bundle in `scripts/nx/bundles.mjs`, then check `checks:plan` selects it. After adding portal text: `npx vitest run packages/gateway/portal/js/i18n` (the hardcoded-text ratchet and catalog parity). After touching `extension/src`: `npm --prefix extension run build:safari` and commit the regenerated bundle. After adding or removing an export, file or dependency: `npx knip`. After touching Swift: the SwiftLint and SwiftFormat lanes in `ios/AGENTS.md`. After merging `main` into a branch, run the plan again: `main` may have gained a rule, a baseline or a registry the branch has not met.
- Establish a focused baseline before editing, then rerun the affected tests while iterating. Re-run `checks:affected` after relevant edits because queued evidence is bound to the planned tree and rejects changed inputs. Use `npm run checks:bundle -- <name>` to add a diagnosed bundle; a narrower manual bundle does not replace the affected gate. `npm run checks:full` remains available for CI, migration validation and manual diagnosis. `npm run test:unit` excludes the spawned-gateway suite; use `npm run test:e2e -- <path/to/file.e2e.test.ts>` for a focused gateway check.
- **No test contacts production Omnesis services** (`omnesis.app`, `omnesis.dev` and every name under them: the relay, the DNS broker, the push relay, the account pages, the website and its installer). A test that needs one starts its own on loopback and names it, for example with `OMNESIS_CLOUD_RELAY_URL`; test, synthetic and spawned E2E gateways have no default relay. Every CI test job runs `scripts/ci/production-network.sh`, which makes those names unresolvable for everything on the runner and fails the job if anything asked for one, even when the code under test swallowed the error.
- **No chat or agent-model inference in tests, ever.** Substitute the model at a production seam: replay backends, puppet/cassette models, or scripted verdict servers. Local embeddings are the deliberate exception when a suite is specifically proving semantic retrieval quality; `search-quality.e2e.test.ts` and `embedder-swap.e2e.test.ts` keep their real local embedding dependency, which `scripts/test-embedder.sh` provides.
- Every new feature or bug fix must include tests. Every new source needs sync (bootstrap + incremental), normalization, and error-handling tests — and a `source-review` skill pass (`.agents/skills/source-review/SKILL.md`, the complete source contract as a checklist) before its PR opens.
- Tests use `vitest`. Place test files next to source files as `*.test.ts`. Spawned-gateway E2E tests are named `*.e2e.test.ts` and live under `packages/collector/src/e2e/`. Two shared harnesses: `SyntheticE2EHarness` boots a real gateway against a chosen universe (default: `default`) and drives real sources; every construction must name its `gatewayMode` (`stable`, `experimental`, `synthetic`, or `synthetic-experimental`) so the spawned product surface never inherits the test runner's synthetic flag. `MultiCollectorHarness` (`multi-collector-harness.ts`) boots a gateway plus any number of in-test pseudo-collectors that pair, hold a WS connection and answer source-lifecycle commands — deliberately no `SyncEngine`, so it covers registration and dispatch; its one document seam is `pushDocuments(collector, docs)`. `SyntheticE2EHarness` pairs the universe's declared device roster and syncs every source as the device the manifest attributes it to (see `docs/universes.md`).
- Existing E2E suites, and what each one proves, are catalogued in [`docs/e2e-suites.md`](docs/e2e-suites.md), one entry per line. Read the entries for the territory you are touching before changing it, and add or update an entry in the same pull request as a suite. A new `*.e2e.test.ts` file must also be listed in a bundle in `scripts/nx/bundles.mjs`, or no lane runs it.
- **The Brain Bench** (`packages/collector/src/e2e/brain-bench/`, suites `brain-*.e2e.test.ts`) is the end-to-end correctness net for the Brain — read its [`README.md`](packages/collector/src/e2e/brain-bench/README.md) before touching the brain or writing a bench test. A bench boots a real gateway with the whole engine live (durable intake → queue → rhythm → drainer → run driver → tool layer → gates → cascades) and substitutes only the model, at the production `background-agent` seam. Two lanes: a **puppet** model that decides each turn from a behavior table and emits real tool calls, and **cassettes** — recorded reasonings replayed with live tool calls, so their writes land for real (`scripts/record-brain-scenario.mjs` builds one from a run transcript). A scripted verdict server makes the fail-open `entailment-verifier` gate (annotations, temporal writes, and observations at the morning recheck) reachable in its reject arm, a scripted decision server (or a universe's decision cassettes) stands in for the `decision` model behind the worth gate, and `OMNESIS_BRIEFS_VIRTUAL_CLOCK` drives day boundaries deliberately instead of by sleeping. **The bench asserts correctness, never quality** — that a decision was carried out properly, never that it was a good decision; quality stays in the scorecard/eval lane so improving a prompt can't redden correctness CI. A brain change that touches a tool, gate, cascade, queue mechanic or rhythm task should add or update a bench test in the same PR.
- `npm run test:e2e` uses a memory-aware launcher: at most two E2E files run in parallel, and only on hosts with at least 32 GiB process-visible total / 16 GiB currently available memory; constrained hosts stay sequential. Suites sharing the real embedder, the timing-sensitive load soak, the restart-sensitive encrypted-sidecar suite, and the headless-Chromium extension suite run in a separate serial phase; aggregate machine reporters also use one serial Vitest process so they produce a single valid output file. `OMNESIS_E2E_WORKERS=1|2` is the explicit benchmark/debug override. The launcher also holds a lane lock for the whole run — a ticket directory under the system temp directory, so lanes of users or containers with separate temp directories do not see each other — and a second `test:e2e` on the same machine queues behind the first (naming it) instead of failing both; `OMNESIS_E2E_LOCK_WAIT=0` fails fast instead of waiting, and `OMNESIS_E2E_LOCK_TIMEOUT_MS` caps the wait (two hours by default). Spawned test gateways use small worker pools while preserving every worker path, so bounded file concurrency does not multiply production-sized pools.
- `npm run validate-universes` (= `npx tsx scripts/validate-universes.mjs`) checks every in-tree universe for structural integrity. Also runs in CI before the test suites.
- Gateway DB tests use unique temp paths (`/tmp/omnesis-test-{uuid}.db`).
- A gateway test that needs a new database file opens it with `createFreshTestDatabase(path)` (`packages/gateway/src/testing/fresh-database.ts`), which copies a schema migrated once per test process in memory instead of replaying every migration on disk for each case. Keep `createDatabase` for tests of migrations, encryption or reopening an existing file.
- Integration tests use ports 17601+ to avoid conflicts with running services.
- **Write tests that hold on a slow runner.** Read [`docs/writing-stable-tests.md`](docs/writing-stable-tests.md) before writing a test that waits, measures time, touches the file system, binds a port or spawns a process: wait for the condition instead of sleeping, never assert an upper bound on elapsed time, give every test its own directory and a system-assigned port, and await every teardown. `npm run test-stability:check` fails a test file that gains one of these; fix the test, or mark a line that is right as written with `// stability-ok: <why>`.

### Shared HTTP changes

Run `node scripts/release/released-http.mjs guard` for the released API floor.
Preserve existing request forms, authorization and response fields. Test the mounted
handler and affected clients against shared fixtures (see the sync-status page).
The portal, iOS, Android and Mac checks run for gateway HTTP changes.
See `docs/upgrade-compatibility.md` for coverage limits and adding another client.

## Fast inner loops

Pick the **narrowest** signal that covers your change first, then widen to
the affected plan before pushing. Measured on
the dev box (warm = the project already built/transformed once this session):

- **One test file** — `npm run test:unit:vitest -- <path/to/file.test.ts>` ≈ **0.5s** wall. This is the
  tightest loop; use it while iterating on a single unit.
- **One package** — `npm run test:unit:vitest -- packages/<pkg>` ≈ **1.3s** wall for a ~40-file package.
  Use it once a file passes, to catch cross-file fallout within the package.
- **A portal-only change** — start with `npx vitest run packages/gateway/portal` (~2s),
  then use the affected gate for typechecks, lint, privacy and the declared portal bundle.
  The portal bundle checks file serving and route fallback in `portal.e2e.test.ts`.
  For bootstrap or sign-in changes, also run `gateway-startup.e2e.test.ts`: it checks browser
  startup, token consumption and the requested view through the production entrypoint.
  Keep the mandatory screenshot for the affected view.
  The portal lane does read the stylesheet — `js/stylesheet.test.ts` parses `css/style.css`
  and fails on an unbalanced brace, which otherwise silently drops every rule after it — so
  a CSS-only change is not untested, but a screenshot is still the only check on what it
  looks like. Shared gateway changes select their declared backend and client
  bundles through the affected plan.
- **Developer-script smoke tests** — `npm run test:unit:smoke` runs the gateway-spawning
  script checks separately from the bulk unit workers. `npm run test:unit` includes this lane
  automatically; the split keeps the isolated gateway boot out of the bulk unit workers.
- **Type errors, one package** — `npx tsc --build packages/<pkg>` builds only that package
  plus its dependency chain (warm ≈ 0.2s; cold ≈ 0.8s for a small leaf package, ~3s for
  `core` + its deps). The monorepo uses project references, so `tsc --build` is **incremental**
  — it consults each package's `.tsbuildinfo` and rebuilds only what changed.
- **`npm run typecheck:fast`** — `tsc --build` over the app packages (`gateway`, `collector`,
  `cli`) and their shared-library deps, **skipping the ~30 standalone provider packages**.
  Cold ≈ **10s** vs the full `npm run typecheck` (all 45 project references) cold ≈ **16s**;
  warm both finish in well under a second. Pass a package path to narrow further:
  `npm run typecheck:fast -- packages/<pkg>`.
- **`npm run typecheck:watch`** — `tsc --build --watch`; leave it running in a pane for a
  live red/green type signal as you edit, instead of re-invoking the full typecheck each time.

The affected plan is the authoritative branch gate. It includes production and
test typechecks, lint, unit work and declared integration/native bundles for the
current inputs. Full validation remains an explicit diagnostic command and the
uncached main-CI contract.

On a host with managed checks configured, use `npm run checks:status` to inspect
running and queued jobs and `npm run checks:cancel -- <id>` to cancel your job.
Cancel and wait for termination before removing its worktree. See
`docs/agent-gotchas.md` for scoped test filters, logs, lint prerequisites, and
migration conflicts.

The native (iOS/Android) surfaces have the same shift-left split — a **fast pure-logic lane**
(no simulator/emulator build) before the slow visual build. Both bridge to a configured macOS
host over `ssh` (`export OMNESIS_EPIC_MACOS_HOST=<your-macos-ssh-alias>` — unset is a clear
error; never guessed) and keep the macOS scratch checkout **warm** (a persistent dir + reused
build cache) so repeat runs are fast:

- **iOS logic** — `scripts/ios-logic.sh` runs the SwiftPM `swift test` lane (agent
  timeline/turn builders, health normalizer/cursor, schemas, offline buffer, markdown,
  timing) natively for macOS — **no simulator, no Xcode project, no device build**. Reach for
  it before `scripts/ios-snapshot.sh` (the slow simulator-render visual lane). See
  `ios/AGENTS.md → Fast inner loops (native lanes)`.
- **Android logic** — `scripts/android-logic.sh` runs `./gradlew <module>:testDebugUnitTest`
  for the pure-JVM logic modules (transport decoders, pairing, reducers/models) — **no
  emulator, no Roborazzi render**. Reach for it before `scripts/android-render.sh` (the slow
  Roborazzi visual lane). See `android/AGENTS.md → Fast inner loops (native lanes)`.

## Code style

- TypeScript strict mode. No `any` except in test mocks.
- Imports use `.js` extension (ESM).
- Use `@omnesis/core` for shared types — never import across packages by relative path.
- Use the structured logger (`createLogger` from `@omnesis/core`). Never `console.log/warn/error` in source code (only the logger itself calls console).
- Logger components follow a hierarchy: `gateway`, `gateway:http`, `collector:sync`, `provider:google`, `source:gmail`, etc. Create child loggers with `log.child("sub")`.
- User-visible portal text goes through `t()` and the catalogs in `packages/gateway/portal/js/i18n/` (English plus every other language), and dates and numbers through `js/lib/locale-format.js`; see `docs/i18n.md`. Log lines, API error bodies and `--json` output stay English.
- Logging style: **concise one-liners using template literals**, not structured-data objects. Good: `log.info(\`Sync complete for ${id}: ${count} docs in ${ms}ms\`)`. Bad: `log.info("Sync complete", { id, count, ms })`.

## The writer is one thread

Every write goes through one worker, so anything slow on it stops every other
write on the gateway. Resolve on a reader and hand the writer finished rows;
bound iterating writer ops in sub-batches with a preempt check between them;
and treat a query whose filter no index can serve as work proportional to the
table rather than to the batch. `docs/conventions.md` § "The writer is one
thread" carries the rules and why each exists.

## Database migrations

Any change that modifies the gateway SQLite schema or makes existing data stale needs a migration. Idempotent (safe to run multiple times), runs on startup before the first sync. Omnesis has multiple live users on differing schema versions, so an install several versions behind must upgrade cleanly by replaying every migration it lacks, and a migration is **never removed**: when its transform becomes obsolete, reduce it to a no-op **tombstone** (a no-op `up` with a description saying why).

Migrations come in two kinds. The **numbered chain** (`MIGRATIONS` in `packages/gateway/src/data/migrations.ts`) is closed at `LEGACY_SCHEMA_HEAD`; it stays contiguous, each step stamping `PRAGMA user_version`, and `schema.migration.test.ts` fails if it gains an entry. **Every new migration is keyed**: append it to `KEYED_MIGRATIONS` in `keyed-migrations.ts` with a permanent key (`YYYY-MM-DD-short-name`) and an explicit `invalidatesSourceCursors`. A database that has run the whole numbered chain switches once to `KEYED_SCHEMA_VERSION` and records each keyed migration it applies in `applied_migrations`, so a patch release, `main` and a fork can each add migrations without colliding. A migration ported from a fork or cherry-picked onto a release branch keeps its key, and every key a release shipped stays in `main`'s list. Because a release branch or fork can apply keyed migrations in another order, each must reach the same schema whichever others already ran: `scripts/release/released-migrations.json` records every release's order (`npm run release -- version` writes it) and `migration-convergence.test.ts` replays each one. A migration normally runs inside the runner's transaction; the `ownTransaction` flag exists only for SQLite's 12-step rebuild of a table that other tables reference (it needs `PRAGMA foreign_keys` OFF and `legacy_alter_table` ON, both inert or harmful inside a transaction) — such a migration owns its BEGIN/COMMIT, runs a table-scoped `PRAGMA foreign_key_check` before committing, and the runner records it afterwards; migration 131 is the reference. A rebuild must copy every column the table has, not a fixed list, or a column another migration added first is lost.

How versioning, migrations, and cross-version compatibility are encoded — the lockstep product version, the machine-readable compatibility manifest (`packages/core/src/compat.ts`, exposed at `GET /admin/compat` and a subset on `GET /health`), the per-store policy classification, the WS/pairing protocol gates, and the `omnesis update` preflight — is encoded in `packages/core/src/compat.ts` (the compatibility manifest and per-store policies, with doc comments) and `packages/cli/src/update/` (the `omnesis update` preflight). Read those when touching versioning; keep `website/docs/updating.html` accurate on the operator-visible behavior (the update's own pre-upgrade backup, forward-only migrations, the restart order and the rollback).

## Releases & packaging

Read `docs/releasing.md` before touching anything publish-related. The essentials:

The daily/manual historical upgrade cohort (`docs/upgrade-compatibility.md`) and
full validation must both pass on the exact tagged commit. Keep baseline
checkouts and test state isolated; never substitute candidate code with an old
version label as evidence of historical compatibility.

- `npm run release -- <plan|version|pr|tag|status|github-release|sync-main>` is the single entry point; it owns everything from the changeset to the annotated tag (including the iOS and Android version fields) and never pushes. Pushing the tag triggers `.github/workflows/release.yml`, which always creates the GitHub Release with the changelog section and publishes the release images unless the repository variable `OMNESIS_IMAGE_PUBLISH` is `0`; its npm publishing step stays a dry run until `OMNESIS_RELEASE_PUBLISH` is `1`.
- All `@omnesis/*` packages version in **lockstep** (one product version, served on `GET /health`, printed by `omnesis --version`, tagged `vX.Y.Z`).
- Repo manifests stay **src-pointing** (`main`/`exports`/`bin` → `src/*.ts`); `scripts/release/` transforms them to `dist/*.js` at publish-stage time, never in the repo.
- Code that spawns a sibling worker thread or subprocess must use `resolveWorkerEntry` / `resolveSubprocessEntry` from `@omnesis/core` so it works both under tsx (dev) and compiled (published).
- Start every worker thread as an `AddonSafeWorker` (`@omnesis/core/addon-safe-worker`), never a plain `Worker`: stopping a thread, or exiting, while it loads a native addon such as `better-sqlite3` aborts the whole process, and `AddonSafeWorker` makes both wait for the load.

## Restarting running services

- **Gateway and collector** — remind the user to restart if changes affect runtime behavior.
- **Portal static files** (`packages/gateway/portal/`) — served from disk on every request, no caching. Edits show on the next browser refresh; no restart needed.

## Shell commands

- Use `rm -f` (not bare `rm`). The sandbox runs `rm` interactively, which appears to succeed but silently skips deletion. Verify with `ls`.
- Node 24.22.1 or newer within Node 24, or Node 26.12.1 or newer, is required. Ensure `node` and `npm` resolve to that toolchain before running repository scripts.
- Environment footguns (sandbox-blocked foreground `sleep`, `pkill -f` self-match, zsh `noclobber` `>!`, Playwright `networkidle` on SSE/WS pages, the worktree symlink-farm) are consolidated in [`docs/agent-gotchas.md`](docs/agent-gotchas.md). To kill throwaway processes by pattern without killing yourself or no-op'ing on a wrong pattern, source `scripts/lib/safe_kill` (drops `$$`/`$PPID`, fail-loud on a zero/self-only match) instead of bare `pkill -f`.

## Source roadmap process

A master GitHub issue tracks **which data sources exist, are planned, or are off-limits**. It carries the status table (Implemented / In progress / Planned / Won't implement) and is the chronological ledger via comments.

Process notes:

- **Viability rule.** A source is viable only if Omnesis can authenticate once and then sync from it automatically in the background. Sources whose only ingestion path is a manual user-triggered file export (Google Takeout, Facebook DYI, Instagram personal export, Google Photos Picker) are **Won't implement**. A platform that ends the authorization on a date it states up front and lets the user renew it (a bank consent, Google's Data Portability access) still qualifies: between renewals nothing is asked of the user, and the source reports the date so Omnesis warns ahead of it.
- **One master, many sub-issues.** New per-source proposals go in their own issue, then become a sub-issue of the master roadmap issue via the GitHub native parent/child relationship. Don't open a new umbrella issue.
- **Won't-implement sources don't get deep-dive issues** — just a row in the roadmap's "Won't implement" table with a one-liner reason.
- **Bug reports & enhancements for shipped sources are NOT sub-issues of the roadmap** — they're standalone issues. The bottom of the roadmap's body lists them by source family for visibility.
- **Update the roadmap when status changes.** Ship a source → move row from Planned to Implemented. Drop a Planned source → move to Won't implement with a reason.

The user-facing explanation of viability and source contributions lives in `website/docs/building-sources.html` and the source list in `website/docs/sources.html`. Update those when the contract changes; the roadmap carries only the status / ledger. The reviewer's checklist for a new source is the `source-review` skill (`.agents/skills/source-review/SKILL.md`) — when the source contract gains or loses an obligation, update that file in the same PR.

## Synthetic-corpus universes

Synthetic-data fixtures (cast, per-source fixtures, replay-agent scenarios, seed source list) live in self-contained universes under `evals/universes/<name>/`. The demo gateway (`scripts/start-demo-gateway.sh --universe <name>`) and the synthetic E2E harness (`new SyntheticE2EHarness({ gatewayMode: "stable", universe })`) both honor this. Default universe is `default`. See `docs/universes.md` for the manifest schema, authoring workflow, gateway-mode contract, and validator.

## iOS development workflow

iOS-specific rules — XcodeGen, device deploy, the mandatory SwiftUI preview + snapshot self-critique loop, TestFlight — live in `ios/CLAUDE.md` (symlinked as `ios/AGENTS.md`). Read it before touching anything under `ios/`.

On a host without Xcode (e.g. the Linux dev box), `scripts/ios-snapshot.sh` bridges the snapshot self-critique loop to a configured macOS build host: set `OMNESIS_EPIC_MACOS_HOST` (unset → a clear error, never a guessed alias), and it rsyncs your **uncommitted** `ios/` tree to a dedicated scratch checkout on the host (hard-fails if that path is the primary checkout or a `_work` runner clone), runs the snapshot suite over `ssh` with code-signing disabled, and rsyncs the PNGs back to `/tmp/omnesis-snapshots/` for you to `Read`. See `ios/AGENTS.md` → "Bridging the snapshot loop from a non-macOS box".

## One change, every application

Omnesis has a web portal, an iPhone app, an Android app, a Mac app (SwiftUI, `desktop/src/Omnesis.Desktop.MacOS/`), and
Linux and Windows apps (native shells in `desktop/` that draw the screens of `packages/desktop-ui`).
Each is native, so a change to what one of them does or says does not reach the others by itself:
**whoever changes a journey finishes it everywhere it belongs, in the same pull request.**

`surfaces/` says which journeys exist, which files do them in each application, and where each belongs. Read
`surfaces/README.md` before you change an interface.

- Before: `npm run surfaces -- show <file or journey>` names the same journey's files in the other applications.
- A new journey, page or setting: decide where it belongs with the rules in the README, add it to the map, and
  **ask the maintainer when the rules leave you in doubt**. Never settle a doubt by leaving an application out.
- After: `npm run surfaces`. Every pull request runs it, and it fails when an application was forgotten. If one needs
  nothing, or cannot be finished now, `npm run surfaces -- answer` records what you found there. `owed` is a debt that
  every later run names, not a way around the work.

The Linux and Windows applications are experimental: the website does not mention them, their changes get no
changeset, and no release builds, attaches or publishes them or `@omnesis/desktop-ui`.

## Portal development workflow

**Mandatory: screenshot + Read + self-critique for any `portal/` change.** The web portal (`packages/gateway/portal/`) gets the same treatment the iOS guide mandates for SwiftUI — handing the human un-self-checked portal UI is a failure mode. After any change that affects what the portal renders, capture the affected route, `Read` the PNG, and critique your own render (did it render the intended content, not a blank/error/empty-state page?) **before** asking the human to look.

Use `scripts/shot-portal.sh <route> [--wait <selector>] [--click <selector>]`: it boots (or reuses) an isolated **synthetic-data** gateway from the current worktree on a high port, navigates the headless portal to `/portal/<route>`, waits on a **selector** (never `networkidle` — the portal holds SSE/WS; see `docs/agent-gotchas.md`), optionally clicks one, and writes a PNG to `/tmp/omnesis-portal-shot-<route>.png` for you to `Read`. **Never shoot the live gateway** — the script only ever drives its own isolated instance (never port 7600 / `~/.config/omnesis`). It is an **on-demand** capability — there is no golden-screenshot corpus to maintain; you capture, look, and critique each time. Routes are the portal's nav routes (`""` and `agent` are both the Ask landing, plus `search`, `people`, `sources` (with `sources/add` and `sources/add/<type>` for the Add a source page), `approvals`, `capture`, `privacy`, `watches`, `debug`, and `settings` — the last two being tabbed pages, whose tabs are addressed as `debug/data`, `debug/sql`, `debug/graph`, `debug/metrics`, `debug/background-jobs`, `debug/calendar`, `debug/cognition`, `debug/doctor`, and `settings/config`, `settings/omnesis-md`, `settings/models`, `settings/access`, `settings/access/connect` (the connect-an-agent dialog), `settings/policies`, `settings/devices`). Pass `--keep` to leave the gateway up across several shots.

## Known performance work

The gateway's slow-request tail comes from writer-worker queue contention. Before starting any HTTP-latency / writer-worker / backfill-worker performance work, know its levers: the four incremental compute/upsert splits (`refreshPeopleCounts`, `touchTokenUsage` coalescing, `reconcileUnresolvedLinks`, `runMergePass` candidate-selection) and the structural priority-queue alternative. Bench each change before and after.

## Labelling GitHub issues

The repo's issue-label set is defined in [`docs/issue-labels.md`](docs/issue-labels.md) — read it before filing or triaging an issue. It is deliberately minimal: there is **no `type:` / `area:` / `topic:` taxonomy** (those axes were removed) and **no priority axis**. The labels are the GitHub-native states (`good-first-issue`, `help-wanted`, `question`, `duplicate`, `wontfix`, `invalid`) and a few workflow labels. Don't reintroduce the old axes or mint new label families ad hoc; keep `docs/issue-labels.md` and the GitHub label set in sync when the set changes.

## Anchor GitHub issues in the code

When you open a GitHub issue for a new feature, a bug to fix, a planned refactor, or any other tracked work that has an identifiable home in the code, also drop a short comment at the relevant call site(s) referencing the issue (e.g. `// See #312 — planned: …` or `// Known bug: #287`). This is the durable link between the tracker and the code: future agents reading that file will discover the issue without having to search GitHub, and can pull it up for the full context, history, and discussion.

Keep the comment minimal — one line, the issue number, and a few words of "what this issue is about". The issue itself carries the detail; the comment is just a pointer. Remove the comment when the issue is closed and the work is done (no stale `// TODO #123` markers left behind once #123 ships).

## Other instructions

- Always ensure tests pass after implementing a change.
- Always ask whether test coverage is good and whether new tests are needed.
- When fixing a bug, ask whether the fix could introduce staleness or race conditions.
- Always check `README.md` is up to date.
- Always check this file (`CLAUDE.md`) is up to date — it carries agent-specific rules; keep it slim and accurate.

Every gateway, CLI and collector offers the Omnesis account and the cloud
relay; there is no opt-in. A real installation uses the official hosted relay
unless it names another, and reaches it only once the owner connects it (or a
saved connection starts). A synthetic, test or spawned E2E gateway uses only a
relay it names and never falls back to the hosted one. New accounts need an invite link the relay's
operator signs offline (`packages/cloud-relay/src/invites.ts`).

The gateway's own Tailscale device needs no opt-in: a gateway has it when its
installation includes the helper program (the Docker image does; a source
checkout's `npm run build` builds it, downloading the pinned Go toolchain in
`scripts/tailnet-helper/go-toolchain.json` where Go is missing, and a failure
there never fails the build), and it stays idle, writing
nothing, until the owner turns it on. Without the helper the gateway has no
device routes, no `tailscaleEmbed` on `/health` or `/status`, and offers nothing
about it; `packages/gateway/src/tailscale-embed-absent.test.ts` holds that line.
