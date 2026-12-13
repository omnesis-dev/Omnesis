# Agent environment gotchas — cheat-sheet

A consolidated list of the environment footguns that bite autonomous agents
working in this repo. Each entry names the **trap** (the thing that looks like it
worked but didn't, or that fails in a confusing way) and the **fix**. When a new
recurring footgun shows up, add it here rather than re-discovering it.

These are environment/tooling traps. Code conventions live in
`docs/conventions.md`; per-surface rules live in `AGENTS.md`, `ios/AGENTS.md`,
and `android/AGENTS.md`.

## Sandbox-blocked foreground `sleep`

**Trap.** A foreground `sleep N` (or any command that blocks the foreground for a
fixed wall-clock interval) is blocked by the sandbox the agent runs commands
under. Tests and scripts that "wait a bit" with a bare foreground `sleep` hang or
are killed, and a test that spawns a worker with `sleep` as its body to keep it
alive will not behave the way it does in a normal shell.

**Fix.** Never block the foreground on a fixed sleep. To wait for a condition,
poll it (re-run a cheap check in a bounded loop until it's true or a deadline
passes). To keep a throwaway process alive long enough to act on it, spawn it
**detached / in the background** (e.g. `sleep 30 &`, or `setsid`/`nohup` for a
longer-lived one) and capture its PID, then act on the PID — don't foreground the
sleeper. Always bound the wait and clean up the spawned process in a `finally`.

## `pkill -f` self-match

**Trap.** `pkill -f <pattern>` matches against the **full command line of every
process, including pkill's own** and the shell/script that launched it. A pattern
broad enough to catch your target (e.g. the script name, or a substring that
appears in your own argv) will also match — and kill — the very process doing the
killing, or its parent shell. The kill "succeeds" but takes you down with it, or
silently no-ops because the only match was yourself.

**Fix.** Use `scripts/lib/safe_kill` (see below): it drops `$$` (the current
shell) and `$PPID` (its parent) from the match set, and **loud-fails** when the
pattern matches nothing or only the caller — so a wrong/too-broad pattern surfaces
as a named error instead of either a no-op or self-destruction. If you must use
`pkill`/`kill` directly, narrow the pattern, exclude your own PID, and verify the
match set before killing.

## zsh `noclobber` — `>` fails if the file exists

**Trap.** The interactive shell here runs with zsh's `noclobber` (a.k.a.
`no_clobber`) option set: the `>` redirection **refuses to overwrite an existing
file** and errors with `zsh: file exists`. A script step that does
`something > out.log` works the first time and then fails on every rerun, which
reads as a spurious failure unrelated to what you changed.

**Fix.** Either truncate-overwrite explicitly with `>!` (`something >! out.log`),
or `rm -f out.log` before the redirect. Appends (`>>`) are unaffected. Prefer
`>!`/`rm -f` over assuming a clean working dir.

## zsh does not split unquoted variables

**Trap.** `FILES="a.ts b.ts"; npx vitest run $FILES` passes one argument,
`a.ts b.ts`, in zsh; a loop over `$LIST` runs once. The command usually still
exits 0 having matched nothing.

**Fix.** Use an array (`files=(a.ts b.ts); npx vitest run "${files[@]}"`), or
`${=FILES}` to split on purpose. Check the count a filter matched before
believing a green result.

## Interactive `cp`, `mv` and `rm` aliases

**Trap.** A shell profile that aliases `cp`, `mv` or `rm` to their `-i` forms
makes them wait for an answer no agent shell can give. The command hangs, or
returns having skipped the file.

**Fix.** `command cp -f src dst </dev/null` (likewise `command mv -f`, `rm -f`),
and check the result with `ls`.

## A commit touching many files and the ESLint hook

The pre-commit hook lints the staged files in one type-aware ESLint process
with an 8 GiB heap. If a very large commit still runs out of memory, commit it
in parts; do not pass `--no-verify`.

## Playwright `networkidle` never fires on SSE pages

**Trap.** `waitForLoadState("networkidle")` (and `waitUntil: "networkidle"`)
waits for the network to go quiet for 500ms. The portal holds **long-lived
connections** — long-lived SSE streams (the agent stream plus live config, auth-flow, and
import-history updates) — so the network is _never_ idle. A wait on `networkidle` hangs until the
timeout, then fails, even though the page rendered fine.

**Fix.** Wait on a **selector** that proves the thing you care about is present
(`page.waitForSelector("…")`), or on a readiness endpoint (`GET /health`) for
gateway boot — never on `networkidle`. The committed `playwright.config.ts`
follows this: its `webServer.url` is `${baseURL}/health`, not a page load. Mirror
that in any new portal e2e or screenshot script.

## Worktree symlink-farm — workspace package resolution

**Trap.** In a secondary git worktree, a naive `ln -s primary/node_modules
node_modules` is **subtly broken**. Inside the hoisted npm workspace,
`node_modules/@omnesis/<pkg>` are themselves symlinks like `../../packages/<pkg>`.
Resolved through the primary's `node_modules`, they land in the **primary's**
`packages/<pkg>` — so your worktree's edits to a shared workspace package are
invisible to other packages in that same worktree. The symptom is confusing:
"no exported member" typecheck errors against code you just added, or tests that
pass green against stale source.

**Fix.** Run `scripts/setup-worktree.sh` from inside the worktree. It builds a
symlink **farm**, not a single symlink: every third-party top-level entry is
shared, while `@omnesis`, the unscoped `omnesis` entry package, and its
`.bin/omnesis` executable resolve into **this** worktree's `packages/*`. The
`@omnesis` links are read from this worktree's own workspace manifests, so a
workspace package the primary has not installed yet still resolves.

**Trap.** The primary checkout's install can be weeks behind the lockfile a
branch carries. Tests then run against other versions of third-party packages
than CI installs, and fail (or pass) for reasons that have nothing to do with
the change.

**Fix.** The script compares the primary's install with this worktree's
`package-lock.json`. When they match it shares the primary's. When they do not,
it shares a store built once with `npm ci` for that exact lockfile and platform,
under `~/.cache/omnesis/worktree-deps/` (`OMNESIS_WORKTREE_DEPS_DIR` moves it);
every worktree on the same lockfile reuses it, and a store nobody used for two
weeks is removed. It prints which one it used. Run the script again after a
merge or rebase that changes the lockfile. `node scripts/check-worktree-deps.mjs`
lists the packages whose installed version differs from the lockfile: run it
before investigating a local failure that looks unrelated to your change. Never
run `npm install` inside a farmed worktree: it writes through the links into
the shared install.

## `actions/setup-node`'s `cache: npm` and the persistent-runner trap

The validation workflows run on ephemeral GitHub-hosted runners and declare
`cache: npm`: each job starts on a clean machine, and restoring `~/.npm` keyed
by the lockfile is what keeps `npm ci` quick there.

On a long-lived (self-hosted) runner the same line does harm. `~/.npm` already
persists between jobs, so the action only ships an ever-growing copy back and
forth: one such cache reached 8.1 GB, its restore died when the download's own
token expired ten minutes in, and the step spent another ten minutes giving up
— twenty minutes of a twenty-five-minute job, which looked for all the world
like a test timeout.

Two jobs deliberately stay uncached: the harness-conformance lane, whose pinned
third-party installs start clean, and the release workflow, which builds what it
publishes from nothing restored.

## Pinned harness conformance

The OpenClaw and Hermes managed integrations cross APIs owned by other
projects. Typechecking the OpenClaw SDK and testing a hand-written Hermes host
do not prove that either real loader still accepts the packaged plugin.
`.github/workflows/harness-conformance.yml` therefore runs two independent
nightly lanes: each installs one deliberately pinned harness, completes the
real `omnesis connect` ceremony against an isolated Gateway with subscription
capability enabled, and starts the real host long enough to prove the exact
full three-tool registration contract.

Advance a harness pin deliberately. Run both lanes manually before merging a
pin change. Keep Hermes's full commit immutable in the workflow and
OpenClaw's exact dependency immutable in `package.json` and the package lock.
These tests never issue a prompt or invoke a tool. They boot with no model
credential; the OpenClaw lane disables its startup update check, while Hermes
disables startup model warmup, optional downloads, and lazy installs. Adding
an agent turn here is forbidden even if pointed at a cheap or local chat
model—the repository-wide test policy substitutes chat models at a production
seam instead.

## Scoped tests and shared-machine checks

**Trap.** Vitest's positional filters match substrings anywhere in a file path.
`npx vitest run extension` also selects `browser-extension.e2e.test.ts`, and a
package filter can start gateways when only unit tests were intended.

**Fix.** Use `npm run test:unit:vitest -- extension/` or
`npm run test:unit:vitest -- packages/<pkg>/` for unit checks. That command
excludes E2E and the separately scheduled developer-script smoke suite. Use
`npm run test:unit:smoke` for the latter, and
`npm run test:e2e -- <path/to/file.e2e.test.ts>` for a selected E2E suite.
The aggregate `test:unit` command prepares compiled workspace artifacts for the
release-staging tests; focused units avoid that full prerequisite.
Use `npm run checks:plan -- --base origin/main` to inspect the Nx selection and
`npm run checks:affected -- --base origin/main` for the final implementation and
review pass. The plan includes committed branch changes plus staged, unstaged,
untracked, deleted and renamed paths. If the checkout changes while a queued
task waits, the task rejects the stale fingerprint and must be replanned.

Nx owns dependency discovery, affected calculation, task ordering and local
caching. The installed shared-host and native dispatchers still own physical resource
admission. A cache hit therefore takes no heavy reservation; a cache miss enters
the matching lane. Use `npm run checks:bundle -- <bundle>` for extra diagnostic
coverage and `npm run checks:full` for an explicit uncached full run. Missing Git
history, unsupported paths and global toolchain inputs widen visibly rather than
producing an empty green plan.

CI runs this affected selection on pull requests: the `scope` job of
`.github/workflows/full-validation.yml` (`scripts/nx/ci-scope.mjs`) plans the
pull request's merge commit and runs the selected lanes, including macOS when
selected. Conservative fallbacks widen Linux coverage; native coverage follows
the planner's path and bundle rules. Every push to `main` runs all Linux lanes
on GitHub-hosted runners and keeps its own commit-keyed run. A newer push to a
pull request cancels that pull request's older run; main pushes do not replace
older runs. Full sweeps include macOS at 01:17 and 13:17 UTC. Manual dispatch
defaults to `lanes=all`; `lanes=linux` runs Linux only and is used by Dependabot
after its merges. The README badge reads `ci-status.yml`: the newest completed
full sweep must pass, along with the newest completed Linux-only run if it is
newer; cancelled and skipped runs are ignored. The release workflow accepts a
tag only when a scheduled or all-lanes manual validation passed at the exact
tagged commit. A Linux-only run cannot authorize a release.

A scheduler is optional: without one, these commands run locally with bounded
unit workers and the E2E lane lock. To integrate a host scheduler, put a JSON
`{"command":["/absolute/path/to/scheduler"]}` in
`~/.config/omnesis-dev/scheduler.json` (outside the application config directory).
The adapter accepts `run --kind <kind> -- <command> <args...>`, `status`, and
`cancel <id>`, preserves exit codes and stdout/stderr, and sets
`OMNESIS_TEST_SCHEDULER_ACTIVE=1` in admitted children to prevent nested queues.
`OMNESIS_TEST_SCHEDULER_CONFIG` selects another config file;
`OMNESIS_TEST_SCHEDULER` selects an executable directly (`0` disables admission).
Host capacity and CI priority belong to that adapter's local policy, not the
application configuration. Full unit runs default to at most four workers
(`OMNESIS_UNIT_WORKERS=1..8` overrides); focused file/package checks use at most
two and bypass heavy-job admission. Broad filters such as `packages/` still queue.
`npm run test:e2e -- --who --json` inspects fallback lane ownership without
starting tests; `--status-file <path>` records its queue and phase lifecycle.

When the host has managed checks configured, `npm run checks:status` identifies
running and queued jobs; `npm run checks:cancel -- <id>` cancels a job by its
recorded identity. Cancel your jobs and wait for termination before removing
their worktree. A queued job is still alive and still needs its checkout.
Use the reported job state and exit result to distinguish waiting, failure,
and successful completion. A notification that a shell waiter finished is not
proof that tests passed. Keep job records and logs outside tracked files.

The test commands emit concise `[tests]` file-completion lines alongside the
normal Vitest output. Each run announces a temporary progress-file path. Set `OMNESIS_CHECK_PROGRESS_FILE` to a writable path
outside the checkout for atomic JSON progress (state, completed and failed file
counts, and the most recently completed file). Its parent directory must exist.
Counts describe one Vitest invocation; a new E2E phase or unit sub-lane resets
them. Use the outer command exit code for the complete check result.

Do not infer failure from expected gateway warnings, or success from their
absence. Inspect the test result and exit code. Avoid overlapping independent
full unit, E2E, and lint runs on an unmanaged host; an E2E lock only coordinates
other invocations of that launcher, not every process consuming memory.

## Linting a fresh worktree

**Trap.** The OpenClaw compatibility entry imports
`packages/agent-integration/dist/openclaw.js`. That is a deliberate compiled
runtime entry, so an unbuilt checkout can report `import-x/no-unresolved` even
though the TypeScript source exists.

**Fix.** Use `npm run lint`, which prepares the integration package before
linting and supplies the shared Node heap default. If invoking ESLint directly,
first run `npx tsc --build packages/agent-integration`. This incremental package
build is sufficient; do not suppress the unresolved-import rule or copy another
worktree's compiled files. Extra heap permits ESLint's type-aware program to
fit but does not reserve physical memory against concurrent jobs.

## A migration on a branch after rebasing

**Trap.** The numbered migration chain is closed, so a branch that appends to
`MIGRATIONS` fails `schema.migration.test.ts`; and renaming a keyed migration's
key after it ran anywhere makes databases that applied it run it again.

**Fix.** Add migrations to `KEYED_MIGRATIONS` in
`packages/gateway/src/data/keyed-migrations.ts`. Keys never collide, so a rebase
needs no renumbering: keep your key, and keep your entry after the ones already
on `main`. List order, not the date in a key, is the order a fresh database
runs them, so a rebased key may be dated before the entry above it. Ported fork migrations keep the fork's key. Then run your migration's
tests plus `keyed-migrations.test.ts`, `migration-convergence.test.ts` and
`migration-idempotency.test.ts` through `npm run test:unit:vitest -- <paths>`;
the convergence test fails when a recorded release applied migrations in an
order under which yours reaches a different schema.
