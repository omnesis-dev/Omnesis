# Releasing Omnesis

Omnesis versions the `omnesis` entry package and the whole `@omnesis/*` graph
in **lockstep** — one product version across gateway, collector, CLI,
providers, and agent integrations. The version lives in every public package
manifest, is served on `GET /health`, printed by `omnesis --version`, and
tagged in git as `vX.Y.Z`.

One command drives a release: `npm run release -- <subcommand>` (§ [The
release conductor](#the-release-conductor)). It owns everything from the
changeset to the annotated tag and reads nothing outside the repository.
Pushing that tag triggers `.github/workflows/release.yml`, which creates the
GitHub Release, builds signed macOS installers when desktop publication is enabled,
publishes the container images and, once npm publication is
armed, the packages (§ [The tag-triggered workflow](#the-tag-triggered-workflow)).

For the optional archive, Debian, Brew and scoped npm channels, see
[Prebuilt distributions](#prebuilt-distributions).

A release is an annotated `vX.Y.Z` tag. It may be cut on `main` or on a release branch. A
[frozen release candidate](#frozen-release-candidates) starts at a chosen main
commit; a [patch release](#patch-releases) starts at an earlier release tag. Whatever installs "the newest release"
resolves the highest stable version, never the most recently tagged one. The two
historical installer channels resolve from a release tag. A source install checks out
the tag and builds it, and a package install resolves the matching npm
dist-tag. `install.sh --method auto`
prefers the package when the registry serves it and falls back to source
otherwise, so a host with no compiler works as soon as packages are published
and keeps working before that. `omnesis update` follows whichever channel the
host was installed from, and refuses a flag belonging to the other one —
`--edge` on a package install, `--registry` or a non-default `--channel` on a
source checkout — rather than ignoring it and updating to something the caller
did not ask for. `install.sh` refuses the same channel mismatches, and also
refuses `--docker --edge`: container installs resolve released images, while an
ad-hoc commit image is published manually and pinned by its immutable `sha-*`
tag.

To run an arbitrary commit in Docker, start from a normal Docker install that
runs the gateway and collector as separate containers. A maintainer with
workflow publication permission dispatches `.github/workflows/docker-publish.yml`
with `target_sha` set to that commit's full SHA and `push` ("Publish the built
images to GHCR") enabled. It publishes the gateway, collector and updater images
(there is no combined image) tagged `sha-<short-sha>`. Once the images exist,
the host pins the resulting tag and recreates its services:

```sh
sed -i.bak 's/^OMNESIS_IMAGE_TAG=.*/OMNESIS_IMAGE_TAG=sha-0123abc/' ~/.config/omnesis/.env
docker compose -f ~/.config/omnesis/docker-compose.yml --profile update pull
docker compose -f ~/.config/omnesis/docker-compose.yml up -d --force-recreate
```

## License

Omnesis is licensed under the GNU Affero General Public License v3.0. The
`LICENSE` file at the repo root is the canonical text, every published package
manifest declares `"license": "AGPL-3.0-or-later"`, and
`stage-packages.mjs` copies the `LICENSE` file into each staged package so the
published artifact carries it.

## The dev/publish manifest split

Repo manifests point `main`/`types`/`exports`/`bin` at `src/*.ts` and pin
workspace siblings as `"*"`. That keeps the entire dev workflow — tsx,
vitest, `tsc --build` project references, worktree symlink farms — resolving
TypeScript source directly, with no stale-`dist` traps.

Publishing flips both at **stage time**, never in the repo:

- `scripts/release/transform-manifest.mjs` — pure manifest transform:
  rewrites `main`/`types`/`exports`/`bin` from `src/*.ts` to `dist/*.js`
  (+ `types` conditions), pins each `"*"` workspace dependency to the lockstep
  version, strips `devDependencies`/`scripts`, and adds the publish-only fields
  `repository`, `engines` (`node >=24.22.1 <25 || >=26.12.1`), and `publishConfig` (npm
  `access`).
- `scripts/release/stage-packages.mjs` — copies each publishable package to
  `release/staging/<name>/` with the transformed manifest, the built `dist/`
  (compiled tests excluded), runtime assets, and the `LICENSE`. Runtime assets
  are declared per package in `EXTRA_ASSETS`: the gateway's `portal/` and the
  agent integration's OpenClaw manifest/entry plus Hermes adapter bundle. Staging
  rejects compiled modules whose TypeScript source no longer exists, preventing
  incremental-build residue from entering a release. Gateway staging also writes
  `dist/telemetry-build.json`: a clean commit is reported only when the constant
  public upstream advertises it as a main/tag ref or it is proved reachable from
  its main tip. Unknown, modified or
  offline builds use `custom`; provenance failure never blocks packaging. Official image workflows
  generate a gitignored, content-bound proof before Docker removes Git metadata.
  The git-less build accepts that proof only while the Docker source inputs still
  match; changed, missing or unverified archive inputs report `custom`. Local
  checkouts always verify their live history rather than reuse an archive proof.
- `scripts/release/publish.mjs --registry <url> [--tag <dist-tag>]
[--access public|restricted] [--dry-run]` — stages and packs every package,
  then publishes the packed tarballs in dependency order (`publish-graph.mjs`).
  Without `--tag`, the dist-tag is `latest` when the product version is the
  highest stable `vX.Y.Z` tag in the checkout and `release-X.Y` otherwise
  (`highest-version.mjs`); the release workflow decides it from the remote's
  tags right before it publishes and passes it.
  `--registry` is required on purpose: publishing to a local verdaccio for an
  E2E test and publishing to npmjs are the same deliberate command with no
  implicit default. `--dry-run` is the one exemption — it stops after
  `npm pack` into `release/tarballs/` and publishes nothing, which is how the
  release workflow computes its checksums.

  A registry has no transaction across packages and never replaces a
  published version, so the publisher is resumable rather than atomic. All
  staging and packing happens before the first network call. Then, per
  package: a version the registry does not have is published; a version it
  already holds with the same tarball integrity is reported as already
  published and only has the requested dist-tag applied if it points
  elsewhere; a version it holds with a different artifact stops the run
  before anything after it is published, naming both integrities. Running
  the same command again after an interruption therefore continues the
  remaining graph, and the summary distinguishes newly published, already
  published, mismatched and unattempted packages. Leaves publish first, so
  the `omnesis` entry package lands only after everything it depends on and
  an interrupted publish is invisible to `npm install omnesis@<version>`
  until every dependency is in place. Packages that depend on each other
  (`@omnesis/core` and `@omnesis/source-sdk`) publish consecutively, after
  everything outside the cycle they depend on. `--access` defaults to `restricted`
  (org-private packages visible only to npm-org members). Publishing publicly
  to npmjs requires both `--access public` and
  `OMNESIS_ALLOW_PUBLIC_NPM_PUBLISH=1` — a deliberate guard against an
  accidental public push, enforced by `publish-policy.mjs`; local-registry and
  `--dry-run` publishes are exempt.

All non-private workspace packages publish; `EXCLUDED` in
`stage-packages.mjs` is empty. The 22 synthetic provider workspaces and the
browser extension (`@omnesis/extension`) are private development inputs and
never publish. The collector discovers real providers from its runtime
dependencies and synthetic providers from development dependencies only when
synthetic mode is active.

Nothing that publishes may depend on a private workspace. Such a dependency
would name a version no registry has: staging skips the private package while
the manifest transform still rewrites its `"*"` range to the lockstep version,
and the first `npm install` fails with E404.
`scripts/release/phantom-deps.test.mjs` guards both halves — undeclared runtime
imports that root-hoisting would otherwise hide until publish, and declared
dependencies on packages that never publish.

### Chrome Web Store artifact

<!-- The store ZIP's SOURCE.txt links here by this heading's anchor
     (BUILD_INSTRUCTIONS_ANCHOR in extension/scripts/store-package-contract.mjs);
     extension/src/store-release.test.ts fails if the heading is renamed alone. -->

The browser extension is distributed independently from npm. On the exact clean
release checkout, run:

```bash
release_branch=main # release/X.Y for a patch release
git fetch --quiet origin "$release_branch"
release_commit="$(git rev-parse "origin/$release_branch")"
test "$(git rev-parse HEAD)" = "$release_commit"
OMNESIS_EXTENSION_RELEASE_COMMIT="$release_commit" \
  npm --prefix extension run package:store:release
npm --prefix extension run smoke:chromium
```

Resolve the release commit once, before qualification, and carry that immutable
value into packaging. `package:store:release` performs no network or shared-ref
update of its own. It requires a clean checkout at the recorded commit,
refuses to overwrite a different same-version artifact, and requires the
workspace package, MV3 manifest, and
`release-contract.json` versions to match. It creates a source-map-free ZIP in
`extension/artifacts/` with `manifest.json` at the archive root, rejects any
unexpected packaged file, and prints the ZIP's SHA-256. Record the commit,
version, and digest with the store release. The committed copy under
`extension/store/` is the source of truth for listing and privacy declarations;
reconcile it with the current Chrome Web Store dashboard wording before upload.
Use `package:store` for CI and development validation before the release commit
lands.

The archive also contains the project's AGPL license and a `SOURCE.txt` file
that identifies the exact public source commit and its build instructions.
Before uploading the archive, verify that this commit and those instructions
are accessible without repository credentials. A private or inaccessible
source repository blocks distribution of the AGPL package.

`build.mjs` and the packager write to `extension/dist/` and
`extension/artifacts/` unless `OMNESIS_EXTENSION_DIST_DIR` /
`OMNESIS_EXTENSION_ARTIFACTS_DIR` redirect them; the unit tests do so, so
running them never disturbs a loaded unpacked build. `OMNESIS_EXTENSION_TEST_BUILD=1`
produces the variant the headless browser E2E loads (a pinned extension id and
host access granted at install); the build refuses it together with a store
build, and the release test asserts the packaged manifest carries neither edit.
`smoke:chromium` opens a headed browser and waits for a human to approve Chrome's
host-permission dialog; it is a manual release step, not a CI lane.

When the brand or pairing UI changes, regenerate the committed store artwork
with `npm --prefix extension run generate:icons` and
`npm --prefix extension run generate:store-assets`. The generator records a
digest of the options page, stylesheet and icon beside the screenshot
(`extension/store/assets/inputs.sha256`), and a unit test fails when any of them
changed after the last render. Unit tests also verify the icon padding, required
screenshot/tile dimensions, archive allowlist, bundled third-party notice, and
byte reproducibility across timezone and umask changes.

Upload and store submission remain deliberate dashboard actions. Use deferred
publishing when review should finish before the release becomes public. Do not
reuse a version already uploaded to the store.

## Runtime duality

Published packages run compiled `dist/*.js` with no tsx anywhere. Any code
that spawns a sibling worker thread or subprocess must go through
`resolveWorkerEntry` / `resolveSubprocessEntry` from `@omnesis/core`
(`packages/core/src/worker-entry.ts`), which picks the `.ts`-under-tsx entry in
dev and the emitted `.js` sibling when compiled. Module-relative asset paths
(the gateway's `portal/`, `package.json` reads) must work from both `src/` and
`dist/` — both sit one level below the package root, so `..`-anchored paths
are safe.

### Compiled images

Four production-runtime targets are published per release:
`gateway-runtime` → `ghcr.io/omnesis-dev/omnesis-gateway`, `collector-runtime` →
`omnesis-collector`, `combined-runtime` → `omnesis-combined`, and
`updater` → `omnesis-updater`, the one-shot image
`omnesis update` runs in on a Docker install.
`scripts/runtime/stage-runtime.mjs` computes the transitive local workspace
closure of the packages it is given (`--package omnesis`, whose closure
already spans both daemons) and stages only transformed manifests,
compiled output, and declared runtime assets. The daemon images contain focused
production npm dependencies plus the `omnesis` CLI on PATH, run as UID/GID
`10001:10001`, and store mutable state under `/var/lib/omnesis`; none
contains the repository source tree, tsx, Python, a JavaScript package manager,
or a native compiler toolchain. A bind mount or tmpfs at the state path must be owned by that
UID/GID and mode 0700. The gateway image is designed to run with a read-only root
filesystem and a bounded writable `/tmp`.

Run the full image and seed-installer smoke locally with:

```bash
node scripts/docker-runtime-smoke.mjs --build
```

The smoke checks all three images for the same properties — no JavaScript
package manager, the fixed unprivileged identity, an `omnesis` on `PATH`
reporting the product version — and the updater additionally for its Docker
client. It then boots an empty gateway and a seeded one as the non-root user,
checks the portal and health endpoint, requires graceful shutdown, verifies that
each instance mints a distinct bootstrap credential, and confirms the immutable
seed was not modified.

The compiled-image CI and release probe, `scripts/docker/image-smoke.sh`, reports
its role, boot and phase. On failure it captures container state and the last
200 log lines before removing its disposable containers, preserving the original
exit status even if diagnostics or cleanup fail. Fixture API errors name the
mode, method, path and request budget without credentials, query strings or
request/response bodies. These diagnostics do not extend request deadlines.

### Seeded-state artifacts

`npm run seeded-state -- create <spec.json> <output-dir>` creates a content-
addressed SQLite state artifact from a code-owned, default-deny table registry.
It rebuilds each database rather than copying a config directory. Every
production table must be explicitly classified; credential/session/delivery/
active-claim tables are forbidden in code, credential-bearing device columns
require a safe projection, and the bootstrap device is removed so first boot
can mint a fresh credential. Seed provenance is hashed from named input files,
declared row counts are checked, and the main database `user_version` must match
the declared schema version.

Storage policy bindings, trim jobs and their cleanup links never cross this
boundary. Source incarnation markers are also omitted; first boot creates
fresh identities for the copied sources without inheriting deletion authority.

The command prints the SHA-256 of `seeded-state-manifest.json`. Treat that digest
as release metadata outside the artifact itself: a colocated manifest is not an
authenticity boundary. To initialize the compiled image, mount the artifact
read-only, set `OMNESIS_SEEDED_STATE_DIR` and the externally pinned
`OMNESIS_SEEDED_STATE_MANIFEST_SHA256`, and provide a fresh state volume. The
entrypoint verifies the manifest and every database before writing, requires an
exact product-version match, rejects schemas newer than the runtime supports,
and records an idempotence marker. Existing, partial, or concurrently initialized
state fails closed; discard it and start with a fresh volume.

Artifacts are mode 0444 in a traversable 0755 directory so UID 10001 can consume
them read-only. They are distribution artifacts, not backups: specs must contain
only intentionally distributable fictional data. Never use the backup service
or a whole Omnesis config directory as seed input.

## Recording the HTTP contract

The version command records the candidate's HTTP declarations together with its migrations.
Tag preflight checks the recorded declarations against the actual source. Keep existing
snapshots immutable. If an untagged preparation becomes stale after a rebase, restore the
ledger from the preparation branch's base and rerun the version command before merging.
When carrying a patch to main, sync-main uses the patch's own HTTP record, or extracts it
from tagged sources for a branch predating the ledger. Maintenance branches check only
versions up to the candidate. See [HTTP compatibility](upgrade-compatibility.md#http-compatibility-on-a-pull-request)
for the comparison rules and limitations.

## The release conductor

```
npm run release -- plan [x.y.z]     what a release would do to the tree as it stands
npm run release -- version <x.y.z>  apply pending changesets and write x.y.z everywhere
npm run release -- pr               open or refresh the release pull request
npm run release -- tag [x.y.z]      preflight, then create the annotated tag
npm run release -- status           current tag, npm dist-tags, image tags, store versions
npm run release -- github-release [x.y.z] --run <id>
                                    create the release page a release run could not
npm run release -- sync-main <x.y.z>
                                    commit a patch release's changelog, version and
                                    consumed changesets onto a branch off main
```

Every subcommand takes `--dry-run` and every subcommand is re-runnable: each
inspects the tree, does only what is still missing, and says so when there is
nothing left. `plan` is a report and always exits 0 — the blockers it lists are
its answer; `version` and `tag` are the commands that refuse.

**`plan`** resolves the target version the way changesets will (the strongest
pending bump, or the version you name) and prints each step as done, to do,
blocked, or external, with the reason. Planning and versioning reject a changeset
that names a package absent from the repository's workspace manifests, before
writing release files. The tag step names every unmet
precondition at once — a dirty tree, pending changesets, a tag that already
exists on origin — rather than failing on one at a time.

**`version <x.y.z>`** runs `changeset version`, synchronizes the plugin,
extension and contract manifests, refreshes the lockfile with
`npm install --package-lock-only`, writes the version into the native
project files, records the release's CLI surface in
`scripts/release/released-cli-surface.json` (see
[Installer and release skew](#installer-and-release-skew)), and reruns the
lockstep guard. It refuses when no pending
changeset could produce the version you asked for, and it refuses when the
changesets produce a different one — naming the version they do produce. The
native files are `ios/project.yml` and `macos-experimental/project.yml` (`MARKETING_VERSION`), both iOS Info plists
(`CFBundleShortVersionString`) and `android/app/build.gradle.kts`
(`versionName`). Their build counters — `CURRENT_PROJECT_VERSION`,
`CFBundleVersion`, `versionCode` — are deliberately untouched: they advance per
store upload, independently of the product version. The Wear OS app
(`android/wear`) has no version of its own to edit: its build reads the
application id, `versionName` and `versionCode` from the Android app's.

The lockfile is refreshed with `--package-lock-only` rather than a full
`npm install`, so versioning never rebuilds `node_modules` — which would be slow
in CI and destructive in a worktree that shares its dependency tree.

**`pr`** opens the release pull request with the `packages/cli/CHANGELOG.md`
section for this version as its body, or refreshes the body of the PR that
already exists for the branch. The pull request targets `main`; `--base
<branch>` targets a release branch instead (`plan` takes
the same option). It refuses to run from the branch it targets.

**`tag`** runs the existing preflight — fetch origin, require a clean tree,
report the branch and how HEAD diverges from `origin/main` (commits main lacks,
and main's commits that are not in the release; neither is a refusal) and, for
a version below the highest release, the npm dist-tag it publishes under; rerun
the version guard, refuse a schema change on a commit main lacks (§ [Patch
releases](#patch-releases); `--allow-schema-change` overrides it), refuse an
existing local or remote tag, require the [historical upgrade cohort](upgrade-compatibility.md)
to pass on the exact commit with every currently pinned baseline, refuse a commit
with no green `full-validation`
run from the twice-daily schedule or an all-lanes manual dispatch at that exact
commit (the local enforcement of step 7 below: an unvalidated commit would fail
release verification and burn the version number; a full run of a branch's
tip is started with `gh workflow run full-validation.yml --ref <branch>`), and
refuse while the install/update lanes on `main` are red (the newest scheduled
or full dispatch of `install-e2e.yml`, or a push run newer than it; see
`docs/install-e2e.md` § Release gate) — and then creates the annotated tag on the verified commit.
`--allow-failed-install-e2e` overrides only the install/update refusal, for an
emergency release, and prints the red run it overrode; nothing overrides the
full-validation or historical-upgrade refusal, because release verification
would refuse the tag anyway. Pass
`--sign` to sign it with your configured release key. **It never pushes.** The
push is what arms every downstream publication, so it stays one deliberate,
separately typed command:

```sh
git push origin v<version>     # never `git push --tags`
```

**`status`** prints the checked-in product version, the newest tag reachable
from HEAD, the npm dist-tags for `omnesis`, the published image tags, and a
slot for the mobile store versions. Each remote
probe fails soft and says "unavailable" rather than erroring: an unpublished
package and an unreachable registry are both answers.

**`sync-main <x.y.z>`** records a patch release on `main` (§ [Patch
releases](#patch-releases)).

**`github-release --run <id>`** creates the GitHub Release page for a
release workflow run whose `verify`, `packages`, `images` and
`images-manifest` jobs succeeded (and both `desktop` jobs when enabled) but whose
`github-release` job did not create
the page. It refuses a run that is not a release run, a push run for another
tag, artifacts built for another version, and an installer that does not match
its checksum. It marks the page as the repository's Latest release only when
its version is the highest stable tag on origin. It downloads that run's
`release-artifacts` and composes the notes and checksum list with
`scripts/release/github-release.mjs`, the code the workflow runs, from the
changelog at the tagged commit. Then it creates the page with your own `gh`
login on the remote tag's commit. A page that already exists is left alone.

### The boundary

Everything operating on public code and public channels lives in this
repository. Steps that need private credentials or private listing assets —
mobile and browser-extension store submission — do not, and the conductor never
performs them: it names store submission as the next step and stops. A wrapper
that does own those credentials calls these documented subcommands and never
reaches into their internals; `status` accepts the store versions such a wrapper
knows through `--store-versions '{"ios":"…","android":"…"}'` (or
`OMNESIS_RELEASE_STORE_VERSIONS`). The conductor never assumes such a wrapper
exists, and reads nothing outside the repository.

Cutting the tag stays a human decision.

## The site follows the release

Pushing the tag also starts the `site` workflow. It rebuilds omnesis.dev from
`main` with `website/docs/` and the installer files taken from the newest stable
tag — the highest version, so a patch to an older line leaves the site on the
newer release — so the live documentation and installer flip to the release
the moment it is cut, while the blog and landing page keep publishing from `main` and `main`'s
docs stay reachable, unlinked, at `/docs-edge/`. A documentation fix for the
live site is therefore a patch release; `/docs-edge/` shows the fix as soon as
it merges.

## Installer and release skew

The site build (`scripts/site/build.mjs`, run by the `site` workflow) serves
`website/install.sh` from the newest stable tag, together with the docs, so the
installer a user runs normally matches the CLI it installs: a checkout of that
tag, the package of that version, or that release's images under `--docker`.
The skew still exists for an installer run from a checkout of `main` (and in
the minutes after a tag is pushed, when the site already serves the new
installer while that version's package is still publishing), so every command
and flag the installer hands the CLI —
directly, through the Docker launcher and the beside-Docker collector shim it
writes, or in a command it prints for the operator — must exist in the newest
release. A call to something newer must be guarded by a capability probe of
the installed CLI's own help, the way the collector's pairing asks for
`--name`:

```sh
if "$OMNESIS_BIN" pair --help 2>/dev/null | grep -q -- '--name'; then
  set -- "$@" --name "$COLLECTOR_PAIR_NAME"
fi
```

The installer's own test suites cannot see this: their fake CLIs accept any
flag. Three checks hold it instead.

- **The contract test** (`scripts/release/installer-cli-contract.test.mjs`, a
  unit test on every change to the installer or the release tooling).
  `installer-cli-contract.mjs` extracts every CLI call from `install.sh` —
  expanding `"$@"` from the `set --` lines above it and from the function's
  call sites — and checks each against
  `scripts/release/released-cli-surface.json`, the newest release's command
  tree, and against this tree's CLI, which is the next release. A call is
  accepted when the CLI accepts it or a probe of that command's help for the
  missing flag or subcommand sits in the same function, a function it calls,
  or one that calls it. Run it directly with
  `node scripts/release/installer-cli-contract.mjs`; `--tree <checkout>`
  checks against any other tree, such as an older release.
- **The release-skew lane** (`.github/workflows/installer-release-skew.yml`, in
  `full-validation` on every push to `main` and on a pull request that touches
  the installer, the CLI's command definitions or the lane). Its `contract`
  job checks out the newest `vX.Y.Z` tag, reads that release's surface from
  its own source and runs the contract against it, and holds
  `released-cli-surface.json` to it — on a release commit whose tag is not
  pushed yet, to the tree's own surface instead. Its `native` job runs this
  revision's `install.sh` for real against the newest release, built from its
  tag through a fixture remote that keeps the real tags: a gateway host and a
  collector with no terminal (how automation and agents run it), a collector
  on a pseudo-terminal that types the pairing code, trusts the certificate and
  arms the generated passphrase keyring, and the re-run that hands off to the
  release's own `omnesis update`. A preload (`scripts/install-e2e/cli-trace.cjs`)
  records every CLI process those runs start, including the ones whose output
  the installer discards, and each is checked against the installed release's
  command tree. Its `docker` job installs the newest published images with
  `--docker` with no terminal, drives the launcher it wrote, and re-runs the
  installer over that install on a terminal.
- **The lockstep guard.** `released-cli-surface.json` carries the version it
  was read from, and `check-product-version.mjs` refuses a tree whose file
  names another version than the product's — so the release commit has to
  record its own surface, which `npm run release -- version` does
  (`node scripts/release/cli-surface.mjs --write
scripts/release/released-cli-surface.json`). The tag preflight requires a
  green `full-validation` run of the release commit, which includes the lane.

Between the release commit landing on `main` and its tag being pushed, the
file already describes the pending release; the lane still checks the
installer against the newest tag that exists.

## Cutting a release

For a release that follows main, use the steps below. To freeze its scope
while main advances, use [Frozen release candidates](#frozen-release-candidates)
instead; both paths use the same versioning, validation and publication gates.

1. Branch off `main`. The release commit lands through a pull request, and
   `pr` refuses to run from `main`.
2. `npx changeset` — describe the change, pick the bump. The `omnesis` entry
   package and all `@omnesis/*` packages are fixed together
   (`.changeset/config.json`).
3. `npm run release -- plan` — confirm the target version and that nothing is
   blocked.
4. `npm run release -- version <x.y.z>` — every manifest, the lockfile, the
   plugin and extension manifests, the native project files, the recorded CLI
   surface, the release's migrations in its order
   (`scripts/release/released-migrations.json`, which
   `migration-convergence.test.ts` replays), and the lockstep guard, which
   requires that entry.
5. `npm run build && npm run typecheck && npm test` — full validation.
6. Commit, then `npm run release -- pr`. It pushes the branch, then opens the
   pull request or, when one is open, refreshes its title and body.
7. Merge the release commit to `main` and wait for its main-branch CI verdict.
   Dispatch `gh workflow run upgrade-compatibility.yml --ref main` and require a
   green full historical cohort at that exact commit too.
8. On a clean checkout of the release commit (`git checkout --detach <sha>`
   when main has moved on since), `npm run release -- tag` — preflight, then the
   annotated tag on the verified commit.
9. `git push origin v<version>` — this is the act that publishes.

To sign the tag, pass `--sign` and configure the release key in git
(`gpg.format=ssh`, `user.signingkey`), then verify it against the release
allowlist:

```sh
git -c gpg.format=ssh \
  -c gpg.ssh.allowedSignersFile=/secure/path/release-allowed-signers \
  verify-tag v<version>
```

## Frozen release candidates

Freeze the scope of the next release by branching from one selected commit on
main, before auditing it. The first tag of a minor release, such as `v0.9.0`,
can point to the final commit on `release/0.9`; that commit need never be merged
into main. No prerelease tag or published artifact is needed to name a candidate.

Codex can run this workflow with `$release-candidate`; Claude Code uses
`/release-candidate`. Both read the canonical
[shared skill](../.agents/skills/release-candidate/SKILL.md). For example:

```text
Prepare a candidate for 0.9.0 from main commit <full-sha>.
Audit it and prepare fixes; do not tag or publish it.
```

An audit-only request stops after findings and evidence; it does not authorize
fixes, versioning, pushes or CI dispatch. Preparation includes fixes and
qualification as requested, while tagging, publication and merges retain their
own authorization. State the active scope in the audit record.

### Freeze and record the scope

Resolve a requested main tip once after fetching, or use the operator's chosen
commit. Verify it is on fetched main, then create a separate worktree:

```bash
git fetch origin main --tags
candidate_base=$(git rev-parse '<chosen-main-commit>^{commit}')
git merge-base --is-ancestor "$candidate_base" origin/main
git worktree add ../omnesis-release-0.9 -b release/0.9 "$candidate_base"
cd ../omnesis-release-0.9
scripts/setup-worktree.sh
```

Run these commands with failure checking; a failed ancestry check must stop
creation. If the branch or worktree already exists, inspect and resume it rather
than resetting it. Keep the primary checkout on main. When the requested scope includes remote
collaboration or qualification, push the candidate before opening PRs or
starting CI (both need its remote ref):

```bash
git push --set-upstream origin release/0.9
```

An audit-only or local-only request does not authorize this push. Protect
`release/**` like main and land candidate changes through PRs into that branch.
Do not merge or rebase main into the candidate to catch up.

Keep an audit record at an operator-chosen location, defaulting to the ignored
`release/candidates/0.9.0.md` in the candidate worktree. Record the target version,
branch, **immutable initial base SHA**, current candidate SHA, audit scope,
findings and owners, main fix SHAs and their cherry-picks, check commands and
results with tested SHAs/run links, and remaining release authorization. Include
that path and those SHAs in every handoff. This local record is not shared by a
push; supply it to a session on another machine or copy its content to an
explicitly requested shared tracking location. If it is lost, recover the initial
base from a recorded handoff or the operator, rather than guessing from a moving
main or silently selecting a new base.

### Audit and fix only the candidate

Audit the actual frozen tree, including interactions between its changes since
the preceding release. Use the `omnesis-review` checklist and select deeper
checks for the changed areas. A review of the candidate's fixes alone does not
qualify the full release. Report what was reviewed and what remains unverified;
a green test suite is evidence for the audit, not a substitute for it.

For a defect present on main, fix it there in a separate worktree and land the
fix with its regression test and changeset. Then cherry-pick the landed commit
with `git cherry-pick -x <main-fix-sha>` onto a branch off the candidate and open
its PR against `release/0.9`. Review dependencies and conflict resolutions;
rerun the affected tests on the candidate. A fix depending on unrelated work on
main needs an adapted backport, not an implicit expansion of release scope.
Candidate-only defects may be fixed there; record why main needs no change.
Coordinate ownership before starting duplicate fixes. Never assume a fix on main
is already present on the candidate.

A new candidate commit supersedes validation of its predecessor. Keep the base
SHA fixed and update the current SHA and evidence. Resume against those recorded
values; ask the operator before changing the release scope or selected base.

### Qualify and publish the final commit

1. Run `npm run release -- plan 0.9.0 --base release/0.9`. Ensure the pending
   changesets actually produce the requested version; do not discard unrelated
   candidate changesets to force a version number.
2. On a branch off `release/0.9`, run `npm run release -- version 0.9.0`,
   review the notes and migration record, commit, and open the release PR with
   `npm run release -- pr --base release/0.9`. Merge it when authorized.
3. Run the required local checks under the repository's admission rules,
   including the affected gate, and test upgrades from supported earlier
   releases in disposable installations. Check source, package and Docker
   channels where applicable; never exercise an upgrade against live user data.
4. Dispatch `gh workflow run full-validation.yml --ref release/0.9 -f lanes=all`.
   Record the run and its `head_sha`; require a passing all-lanes run on the
   final release SHA. A PR's affected-lane result does not satisfy this gate.
   If the branch advances while validation runs, validate the new tip or check
   out the recorded validated SHA explicitly; never tag a newly resolved tip
   using an older run's evidence.
5. Dispatch `gh workflow run upgrade-compatibility.yml --ref release/0.9` and
   require its full historical cohort to pass at the same final SHA. See
   [Historical upgrade compatibility](upgrade-compatibility.md) for the cohort,
   mixed-version journeys and limits.
6. Present the exact SHA, version, audit findings, upgrade evidence, check
   results and remaining blockers for the operator's release decision. Once
   tagging is authorized, on a clean checkout of that SHA run
   `npm run release -- tag 0.9.0`. Pushing `git push origin v0.9.0` publishes;
   do so only when publication is authorized. Never move an existing tag.
7. In a separate worktree based on current `origin/main`, using main's current
   tooling, record the release with `npm run release -- sync-main 0.9.0`
   and review its generated branch through a PR. Do not run it in the primary
   checkout or switch the candidate worktree to main. This command also works for
   the first minor release cut on a branch: it records metadata, not a merge
   of the candidate's code. Ensure fixes and migration keys reach main too.

All existing gates apply: the install/update gate on main, one release lineage
per minor line, and the schema check described under [Patch releases](#patch-releases).
The schema check compares against the preceding reachable release even for a
new minor candidate. If its numbered migration head differs, inspect every
numbered migration before considering `--allow-schema-change`; do not use that
flag automatically. Keyed migrations retain their keys across backports.

After `v0.9.0` ships, keep `0.9.x` on the lineage containing it. Main can keep
advancing independently toward `0.10.0`; do not cut a separate `0.9.x` there
unless it contains the existing releases of that line.

Installed clients follow stable release tags, npm versions or released images,
not the branch name. A higher stable version cut this way is eligible for
ordinary `omnesis update` from older versions. Actual migration and runtime
compatibility still require upgrade testing. An audit-ready but untagged
candidate is not offered by stable update resolution.

## Patch releases

A patch release carries fixes to users of an earlier release without the rest
of `main`. It is cut on a release branch that starts at the release it
patches, and nothing requires its commits to come from `main`:

1. `git switch -c release/0.8 v0.8.1` and push the branch. Protect `release/**`
   branches like `main`: a full-validation run of the branch is what admits its
   tag, and it runs the branch's own workflow file.
2. Add the fixes, as cherry-picks (`git cherry-pick -x <sha>`, which keeps the
   changeset that came with the fix) or as commits made on the branch, each with
   its changeset. Land them through pull requests against `release/0.8`.
3. Cut the release on a branch off `release/0.8` exactly as from `main` —
   `plan`, `version 0.8.2`, commit — then
   `npm run release -- pr --base release/0.8`, and merge.
4. Validate the merged commit: the scheduled sweep runs only on `main`, so
   dispatch a full run of the branch with
   `gh workflow run full-validation.yml --ref release/0.8` and wait for it to
   pass at that commit. A pull request against a release branch runs the
   affected lanes once the branch's `full-validation.yml` lists `release/**`
   among its pull-request branches; one cut from a release older than that
   needs the dispatch alone. Also dispatch
   `gh workflow run upgrade-compatibility.yml --ref release/0.8` and require
   its historical cohort on the same SHA.
5. On a clean checkout of the merged commit, `npm run release -- tag`, then
   `git push origin v0.8.2`.
6. Optionally, `npm run release -- sync-main 0.8.2` from a checkout of `main`.

**A release from before patch releases.** The branch carries the tooling of
the release it starts from, and the tag-triggered run uses the tagged commit's
own `release.yml`. A release cut before patch releases existed therefore still
requires its tag to be on `main` and publishes as `latest`. Bring the
patch-release tooling onto the branch first, as its own commit, copying these
files and no others: `main`'s other release scripts and their tests describe
`main`'s installer and CLI, and fail against the older tree.

```bash
git checkout origin/main -- .github/workflows/release.yml \
  .github/workflows/upgrade-compatibility.yml .prettierignore \
  scripts/upgrade-compat/ scripts/lib/is-entry-script.mjs \
  scripts/lib/boot-budget.mjs scripts/lib/gateway-boot-budget.json \
  scripts/ci/npm-ci.mjs scripts/ci/production-network.sh \
  scripts/lib/bootstrap-platform.mjs scripts/lib/check-process.mjs \
  scripts/lib/check-process-runtime.mjs packages/core/src/parent-shutdown.ts \
  packages/core/src/node-command.ts packages/platform/src/owned-process-cleanup.ts \
  scripts/release/upgrade-compat-gate.mjs 'scripts/release/upgrade-*.test.mjs' \
  packages/gateway/src/testing/schema-shape.ts \
  scripts/install-e2e/release-skew.mjs scripts/install-e2e/release-skew.test.mjs \
  scripts/release/ci-verdict.mjs scripts/release/ci-verdict.test.mjs \
  scripts/release/conductor.mjs scripts/release/conductor.test.mjs \
  scripts/release/highest-version.mjs scripts/release/highest-version.test.mjs \
  scripts/release/patch-schema-check.mjs scripts/release/patch-schema-check.test.mjs \
  scripts/release/plan.mjs scripts/release/plan.test.mjs \
  scripts/release/preflight-tag.mjs scripts/release/preflight-tag.test.mjs \
  scripts/release/publish.mjs scripts/release/sync-main.mjs scripts/release/sync-main.test.mjs \
  scripts/release/telemetry-build.mjs scripts/release/telemetry-build.test.mjs \
  scripts/release/check-product-version.mjs scripts/release/check-product-version.test.mjs \
  scripts/release/released-migrations.mjs scripts/release/released-migrations.test.mjs \
  scripts/release/http-{surface,history}.mjs scripts/release/released-http.{mjs,json} \
  scripts/release/released-migrations.json
```

Then check that `npm run release -- plan --base release/0.8` runs and that the
copied tests pass on the branch before cutting the release.
Register `scripts/upgrade-compat/*.mjs` as entry points in that branch's
`knip.json`, since the checkout-loaded actor is launched by file path.

**One branch per minor line.** Once a line has a release cut from a branch,
only that branch releases in it: `plan` and `tag` refuse a version whose
`major.minor` line already has a release the commit does not contain. Were
`main` and `release/0.8` both to release under 0.8, either one's next patch
would become the highest version without the other's changes. After
`sync-main` carries v0.8.2 onto `main`, `main`'s next release is v0.9.0: give it
a minor changeset.

**The install/update gate.** `tag` refuses while the install and update lanes
on `main` are red, for a patch release too; `--allow-failed-install-e2e`
releases it anyway when that failure does not concern the patch.

**Highest version wins.** Every pointer that names "the newest release"
resolves the highest stable version, so a lower patch released after a higher
release (v0.8.3 after v0.9.0) never moves anyone backwards. The release
workflow publishes the packages under the npm dist-tag `latest` only when the
version is the highest stable tag, and under `release-X.Y` otherwise; marks
the GitHub Release as Latest under the same rule; and moves the images'
`major.minor` tag only to the highest release of that line, while the exact
`X.Y.Z` and `sha-*` tags are always written. The site, the installer's source
and Docker resolution, and `omnesis update` for source, package and Docker
installs all choose the numerically highest `vX.Y.Z`; an update that would
lower the installed version is refused even with `--force`. A host on the patch
that later updates to a release from `main` moves forward by version, and the
update names only the patch's commits whose change the target lacks: a
cherry-picked fix is not reported as left behind.

**Schema changes.** The gateway's numbered migrations are numbered by `main`:
one added only on a release branch takes a number `main` gives to a different
migration, so a host that installs the patch would skip or misapply `main`'s
migration of that number on its next upgrade. When the release commit has
commits `main` lacks, `tag` compares the numbered schema head
(`packages/gateway/src/data/schema-version.ts`, read from each commit with
`git show`) at HEAD with its value at the base release — the highest stable
tag HEAD contains — and refuses a difference; pass `--allow-schema-change` only
when every numbered migration on the branch is `main`'s own, cherry-picked
unchanged at the number `main` gave it. Keyed migrations, which follow the
numbered chain, are identified by key and may ship in a patch: `tag` lists the
ones the branch adds, and names any `origin/main` does not have yet. Each must
reach `main` under the same key (as a no-op if `main` does not need it) before
`main`'s next release, and `migration-convergence.test.ts` on `main` replays the
patch's order once `sync-main` records it.

**Recording the patch on `main`.** `npm run release -- sync-main <x.y.z>`
reads the release from its tag and the base release it was cut from, and
commits on a new branch `sync-main/v<x.y.z>` off `origin/main`:

- the changelog sections the release added, in every changelog that gained
  one, placed in version order; a section `main` already has is skipped;
  a missing changelog is created only when its adjacent package manifest
  exists on `main` and names the same package as the release;
- the product version, when `main` is below it, so that `main`'s next release
  is numbered after the patch. It writes everything `version` writes except the
  CLI surface, which becomes the patch's recorded surface: the CLI the newest
  release ships;
- the deletion of the changesets the release consumed, when `main` takes its
  version, so `main`'s next release does not announce them again. A `main`
  already past the patch's line keeps them: its own users have not received
  those changes yet;
- the release's entry in `scripts/release/released-migrations.json`, whatever
  version `main` is at, so `main`'s convergence test replays the order in which
  the patch applied its migrations. A keyed migration that exists only on the
  branch must reach `main` under the same key first, or in the same pull
  request: the convergence test fails on a recorded key `main` does not list.

It never pushes; it prints the push and `gh pr create` commands. It does
nothing for a release already on `main` or one `main` already carries, and
`--dry-run` prints the plan alone. Run it from a checkout of `main`, whose
tooling writes `main`'s files, whatever the release branch carries.

When the version pull request was squash-merged, its original preparation
history may contain changesets both added and consumed before the squash.
Fetch that reviewed preparation head, then pass it explicitly:

```sh
npm run release -- sync-main 0.9.0 --prep-ref <preparation-commit> --dry-run
npm run release -- sync-main 0.9.0 --prep-ref <preparation-commit>
```

The preparation commit must have exactly the same Git tree as the published
tag and contain its base release in its history. The command rejects a missing
or mismatched ref before creating a branch or writing files. Only changeset
deletions proved by that history are carried; notes still present in the release,
notes changed on `main`, and unrelated pending notes stay pending. Without
`--prep-ref`, the published tag's own history remains the authority. The command
does not infer consumed notes from changelog wording.

When adopting the released version, all product workspace manifests, including
private workspaces that drifted, and their workspace lock records converge on it.
Third-party lock records stay unchanged; this metadata operation does not
resolve dependencies again. Native marketing versions and the other release
metadata still use the normal version writers, preserving native build counters.

The installer release-skew lane holds the branch's `install.sh` to the highest
release, as on `main`; the site never serves a patch branch's installer while a
higher release exists. On a release branch that does not contain the highest
release, its recorded CLI surface is its own line's latest release.

## The tag-triggered workflow

`.github/workflows/release.yml` fires on a pushed `v*` tag (and on manual
dispatch against an existing tag). This sequence describes the default workflow.
[Prebuilt distributions](#prebuilt-distributions) adds native qualification,
changes which npm package publishes and moves its publication after GitHub.

- **verify** — the tag equals the checked-in product version
  (`check-product-version.mjs`), a `full-validation` run started by the
  twice-daily schedule or an all-lanes manual dispatch on any branch succeeded
  at that exact commit (`ci-verdict.mjs` over the workflow's runs; a
  pull-request run or a later descendant cannot bless the tag), and
  `website/install.sh` still mirrors `scripts/install.sh` byte for byte. It
  also reports the moving pointers the release takes
  (`highest-version.mjs pointers`): the npm dist-tag, whether the GitHub
  Release is marked Latest, and whether the images' `major.minor` tag moves.
  Each job that moves one decides it again from the remote's tags
  (`pointers --remote`) right before the write, so a rerun after a higher
  release, or two releases pushed close together, never moves one backwards.
- **desktop**, when `OMNESIS_DESKTOP_RELEASE` is `qa`, `preview` or `1` — both native architecture jobs
  build, qualify, sign and notarize their complete apps and canonical DMGs.
  Missing credentials or either failed architecture blocks subsequent publication.
  Disabled desktop jobs leave the headless release path unchanged.
- **packages** — build, then the local-registry round trip: publish the staged
  graph to a throwaway Verdaccio, install it through
  `install.sh --method package`, and check the installed `--version` against the
  tag. Then publish either to the configured registry or, by default, to npmjs
  with provenance. The round trip runs whether or not publication is armed; it
  is the check that the staged graph installs and runs.
- **images** — version-tagged multi-arch `omnesis-gateway`,
  `omnesis-collector`, `omnesis-combined`, and `omnesis-updater` images. Both
  architectures are loaded and smoke-tested before publication. The combined
  smoke initializes encrypted storage, checks its paired collector, recreates
  the container against the same volume, and verifies persistent identity and
  reconnection. Release images publish by default; set the repository variable
  `OMNESIS_IMAGE_PUBLISH=0` only for an explicit rehearsal without publication.
  npm publication keeps its separate `OMNESIS_RELEASE_PUBLISH=1` opt-in.
- **github-release** — created on every successful release run, npm armed or not.
  With desktop enabled it waits for both installers, verifies same-run bytes and
  GitHub upload digests while still a draft, then publishes the complete release.
  The release notes
  are the changelog section the release commit generated, plus the SHA-256 of
  `install.sh` and, when the packages were published, of every tarball. The
  installer and that checksum list are attached to the release, so the script
  served at `https://omnesis.dev/install.sh` has a copy pinned to this version;
  the tarballs stay a workflow artifact, since npm is where they are installed
  from. The release is what appears in the repository's release list, in the
  GitHub feed of anyone who stars or follows the repository, and in its
  `releases.atom` feed.

The release page waits for its required build and publication jobs. A failed
job can still leave packages or individual image digests that already published;
these channels have no shared transaction. The npm publisher orders the graph
leaves-first, so the `omnesis` entry package lands only after everything it
depends on, and an install of that version fails to resolve until it does.
To finish an interrupted publication, first rerun the failed jobs of the
tag's own run (`gh run rerun <run-id> --failed`), which keeps the tag's
workflow file. When the fix is in the workflow itself, dispatch it from `main`
against the same tag (`gh workflow run release.yml --ref main -f tag=v<version>`):
the run uses `main`'s workflow file and still builds the tagged commit. Either
way the publisher skips every package the registry already holds byte for
byte, publishes the rest, and refuses to continue past a version whose
registry artifact differs from the one this tree stages. A dispatched run's
`github-release` job has been refused by GitHub with HTTP 403 (`Resource not
accessible by integration`) although its token held `contents: write`, while
tag-push runs created the page. In that case, create the page from the run's
own artifacts with `npm run release -- github-release <version> --run <run-id>`.

**Images publish on a release by default.** The repository variable
`OMNESIS_IMAGE_PUBLISH=0` disables image pushes for a rehearsal; both architectures
are still built and tested, each on its own native runner. Each runner pushes
the digest it booted, and `images-manifest` tags the pair. npm packages remain opt-in through
`OMNESIS_RELEASE_PUBLISH=1`. The GitHub Release page is created after the image
jobs succeed. Each `images-manifest` job ends by pulling its image without
credentials, so the page waits until every image is public. GHCR creates a
package as private the first time it is pushed, and repository visibility does
not change that. Before the first image release, or after adding an image, an
organization owner must allow public packages (organization Settings →
Packages → Package creation → Public). Without that, the package's visibility
setting is disabled. Then make each new `omnesis-*` package public under
Package settings → Change visibility, and rerun the run's failed jobs.
The package destination is a separate choice, not another arming switch. With
`OMNESIS_RELEASE_REGISTRY` unset, the packages step uses npmjs,
`secrets.NPM_TOKEN`, provenance, and the explicit public-publish override. Set
the repository variable to an HTTPS npm-compatible registry URL (loopback HTTP
is also accepted) to use that URL for publication instead; that host receives only
`secrets.OMNESIS_RELEASE_REGISTRY_TOKEN`, which must be nonempty, while the npmjs
credential and override are never exposed to it. In both cases, publication
still requires the exact `OMNESIS_RELEASE_PUBLISH=1`. That switch controls npm packages only. For a package-registry rehearsal, also set
`OMNESIS_IMAGE_PUBLISH=0` if images must not be published.

## Prebuilt distributions

Set the repository variable `OMNESIS_DISTRIBUTION_RELEASE=1` on a release that
contains the distribution tooling. Unset or `0` preserves the historical workflow.
Before enabling it, confirm who controls the `@omnesis/omnesis` npm name, where to host
the Homebrew tap and APT repository, and how users will verify the APT key.
The following switches are independent.

| Distribution | `OMNESIS_RELEASE_PUBLISH` | GitHub Release                                     | Remote npm              |
| ------------ | ------------------------- | -------------------------------------------------- | ----------------------- |
| Off          | Off                       | Installer and checksums                            | None                    |
| Off          | `1`                       | Installer and checksums                            | Legacy `omnesis` graph  |
| `1`          | Off                       | Installer, checksums and eight distribution assets | None                    |
| `1`          | `1`                       | Same eight assets plus installer and checksums     | Only `@omnesis/omnesis` |

Both `preview` and `1` attach signed DMGs. With both
Desktop and distribution enabled, the tap includes the cask. Image publication
keeps its existing switch. Enabling distribution alone publishes GitHub assets.
To rehearse without publishing anything, dispatch `distribution.yml` directly.

### Activate installation instructions one channel at a time

The homepage offers only source and Docker before 0.10.0, even with package switches set. Keep
`OMNESIS_SITE_PACKAGES` empty through the first rehearsal. After the stable
installer supports the method, test a fresh install with the public package
source on a clean machine. Verify the running version and a real paired
collector. Add only verified methods to this repository variable as a
comma-separated list, for example `npm,brew,apt`, then deploy the site
through its normal workflow. Removing a name hides its shortcut on the next
site build. This switch grants no publication authority.

| Name   | Before advertising                                                                               |
| ------ | ------------------------------------------------------------------------------------------------ |
| `npm`  | The scoped launcher is public and can fetch the matching verified archives.                      |
| `brew` | The tap contains the headless formula and installs the same release.                             |
| `apt`  | The signed index and key verification instructions are available and both architectures install. |

During private qualification the site ignores `cask`. Restoring it requires a separate
decision after QA and both signed downloads. Keep the names **Homebrew** for the
background services and **Homebrew (Mac app)** for the future cask.

The native jobs exercise installation changes on disposable Linux and Mac
runners. A same-version switch should restart both services and preserve the
library, collector and sync state. A lower version should leave the running
processes untouched. Never run the matrix against an existing installation.
The VMs use local package inputs. These checks do not prove a public repository
is reachable or that a previous release supports the new command.

### Linux compatibility

Use `CC=gcc-12 CXX=g++-12` when staging on Ubuntu 24.04. A newer compiler
can silently introduce symbols missing from Ubuntu 22.04 and Debian 12,
including in optional native modules. Check the **extracted** archive with
`python3 scripts/runtime/check-linux-abi.py <directory>` before packaging.
The check scans all ELF binaries, including modules loaded only when a feature
is used. It complements the live service matrix and cannot detect every
runtime dependency.
On both Linux architectures, `scripts/runtime/linux-distros.sh` installs the
Debian package offline in Debian 12 and 13 and Ubuntu 22.04, 24.04 and 26.04
containers. Each loads the native transcription module and runs the installed
gateway and collector as an unprivileged user.

### What the release jobs do

1. After the normal exact-commit checks, `runtimes` calls `distribution.yml` with
   the verified SHA. The four native runners produce one archive per host for
   macOS and glibc Linux on arm64 and x64. Each archive carries Node, compiled
   application code, native libraries and the same `omnesis` command. Tests
   use isolated homes, an offline npm install and the host's package manager.
2. `packages` retains the existing local Verdaccio rehearsal. It also wraps the
   four verified archives as two Debian packages, one Homebrew tap archive
   and one small npm launcher. It records the exact eight files, sizes, SHA-256
   digests, version and source revision in the workflow artifact. A failed
   architecture blocks publication. Keep free space for several gigabytes of
   downloads and temporary extraction.
3. `github-release` uses a draft. It checks the recorded files and the remote
   tag and verifies each GitHub upload digest before publishing. A retry
   resumes matching uploads and refuses conflicting bytes. Use the same
   run's artifacts for recovery. A rebuild can produce different bytes.
4. When npm is armed, `launcher` downloads the published `omnesis-omnesis-X.Y.Z.tgz`,
   checks it against the packaging job's digest, and publishes that exact file
   with the remote tag and dist-tag checks. Public npm uses provenance. The
   configured registry uses its own token. Retry the failed launcher job if
   npm fails after GitHub has published. The registry's existing version must
   have the same integrity before a retry can restore a dist-tag.

The npm package contains no native payload or install hooks. On first use it
selects a release archive by platform, verifies its length and SHA-256, then
unpacks it atomically under `~/.local/share/omnesis/npm`. If the user's own
`~/.local` or `~/.local/share` allows group writes, the launcher uses a private
`~/.omnesis-npm` directory instead. Once created, that directory takes precedence
so service restarts can reuse the runtime offline. Every invoking user
needs a supported Node, system tar and enough space for that copy. A new
launcher path, Node path or runtime digest selects a separate copy. Older
copies can still be in use by services. To seed a disconnected machine, copy
the launcher and matching runtime archive from the same verified release.

```sh
npm install -g --offline --ignore-scripts ./omnesis-omnesis-X.Y.Z.tgz
OMNESIS_RUNTIME_ARCHIVE="$PWD/Omnesis-X.Y.Z-linux-arm64.tar.gz" omnesis --version
omnesis setup --role both --dry-run --no-model
```

Run the first command that activates the runtime as the intended service user
before starting a service with a read-only home. A warm launch needs no network.
The prebuilt npm package and legacy graph both expose the command `omnesis`.
Avoid installing both into one npm prefix. The source install and the legacy
`install.sh --method package` path remain available. The latter still resolves
the unscoped package and can lag behind when only the scoped launcher ships.

### Rehearse the adapters locally

From a checkout of the release with locked dependencies installed, put the
authenticated `Omnesis-X.Y.Z-{darwin,linux}-{arm64,x64}.tar.gz` inputs in a
directory named `archives`. Use separate empty output directories. All commands
below leave the registries, repository and running services untouched.

```sh
node scripts/distribution/package.mjs npm --input archives --output npm-output
node scripts/distribution/package.mjs brew --input archives --output tap-output
node scripts/distribution/package.mjs deb --input archives --output deb-output
```

Local npm builds can publish only to a loopback test registry. The release
workflow publishes the exact launcher attached to the GitHub release so that
its checksums match the runtime downloads.

Run the Debian command on Linux with `dpkg-deb` installed. To include the
Desktop cask, add `--desktop-artifacts RELEASE_DIR --revision COMMIT_SHA` to
the Brew command. The directory needs this run's enabled `desktop-release.json`
and both `desktop/<arch>` directories with installer and manifest. With only
the current host's archive, use
`node scripts/distribution/verify-packages.mjs --input archives` for an
isolated offline install and setup previews. Add `--runtime-cli /path/to/omnesis`
to pair the extracted archive with the npm package in both directions. For
each fresh npm home the check allows three minutes to verify and unpack the
archive on first launch. It then removes the archive setting and checks
`--version` again under the same 90-second limit as the other CLI commands.
The Brew option `--test-local-tap`
uses a file URL for a single host's test. Never publish that output.

### Promote the Homebrew tap

Submit the tap update separately after the GitHub release.
Check that this version should become the default before changing either
channel. A patch to an older line must leave newer defaults in place.

Verify `Omnesis-X.Y.Z-homebrew.tar.gz` against the release checksums. Extract
it in a scratch directory. Review and copy `Formula/omnesis.rb` into the tap
repository. Copy `Casks/omnesis.rb` only when both DMGs were released. A
headless-only release leaves an existing cask unchanged. Check that each URL
and digest matches the public asset, test the formula and cask on supported
hosts, then submit the tap change through its normal review. For a tap
`OWNER/homebrew-tools`, test with `brew install --formula OWNER/tools/omnesis`,
`brew test OWNER/tools/omnesis` and `brew install --cask OWNER/tools/omnesis`.
The formula installs the runtime. The cask installs the same GUI app as the
DMG and preserves its own update mechanism.

### Sign and promote an APT snapshot

For automated promotion, enable `OMNESIS_APT_PUBLISH=1` alongside
`OMNESIS_DISTRIBUTION_RELEASE=1` on the release repository. Leave both unset
for development. Only a stable tag push can enter the protected `apt-release`
environment after GitHub publication. Require a reviewer, restrict the environment
to release tags and disable administrator bypass. Before approving, review the
exact tag, workflow, signing scripts and artifact digests.

Configure environment variables `APT_FINGERPRINT` (uppercase primary fingerprint
matching the installation guide) and `R2_ACCOUNT_ID`. Environment secrets are
`APT_SIGNING_PRIVATE_KEY` (armored OpenPGP), `APT_SIGNING_PASSPHRASE`,
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. Scope object read/write access
to the distribution bucket. Signing uses an isolated keyring and no npm install.
Only the promotion step receives storage credentials. The job uses the same
remote highest-version check as npm and compares both published Debian files
with the build outputs.

The public repository at `https://packages.omnesis.dev/apt` uses immutable
packages and by-hash indexes. Preserve previous objects so clients with an
older index can finish. Verify both signatures locally and serve only InRelease
as the signed entry point. The last write replaces it conditionally after
reading back every other object. A failed readback after the last write can
mean the new version is already visible. Inspect the signed version before
retrying. Rerun failed jobs on the original tag push for an interrupted upload.
Manual release dispatch from main cannot promote APT. Investigate any immutable
object conflict before retrying. Never delete an existing key or package to
force publication. Key rotation requires an independent trust transition.

For an isolated rehearsal run the Linux distribution checks with disposable
keys and loopback storage. For a separate manually administered snapshot,
use a trusted Linux signing host with locked project dependencies, `dpkg`,
`apt-utils`, GnuPG and gpgv. Verify both `omnesis_X.Y.Z-1_<arch>.deb` files
against the GitHub release checksums before placing them in `deb-input`. Include
older verified packages that should remain available. Preserve immutable
filenames. A packaging-only fix uses the next positive Debian `--revision`
for **both** architectures. Use the operator-approved GnuPG home and the
full primary key fingerprint for the repository signing key.

```sh
node scripts/distribution/package.mjs apt --input deb-input --output apt-snapshot \
  --base-url https://packages.example.org/omnesis --signing-key "$APT_FINGERPRINT"
```

HTTPS snapshots require matching current revisions for amd64 and arm64.
A local `file:` test repository can contain just the host architecture.
The script signs `dists/stable/Release` as both `InRelease` and `Release.gpg`
and verifies the clear signature. It exports the public key and generates
`omnesis.sources`. Check both architectures with a fresh APT client before
promoting the complete snapshot atomically at the configured HTTPS URL.
Keep signing material off the public host. Publish the trusted fingerprint
through an independent authenticated channel. Clients compare it with
`gpg --show-keys --fingerprint omnesis-archive-keyring.gpg` before installing
the public key at `/etc/apt/keyrings/omnesis-archive-keyring.gpg` and the
source at `/etc/apt/sources.list.d/omnesis.sources`. Verify with
`apt-get update`, `apt-cache policy omnesis`, then `apt-get install omnesis`.
Package installation places the runtime in `/usr/lib/omnesis`. Run
`omnesis setup` as the user who will own the services.

## Signed macOS desktop releases

Set `OMNESIS_DESKTOP_RELEASE` before pushing a stable product tag.

- Unset or `0` skips desktop builds.
- `qa` signs both installers and keeps them encrypted. The public release omits
  both DMGs and the tap archive omits the cask.
- `preview` requires version 0.10.2 or newer and `OMNESIS_DISTRIBUTION_RELEASE=1`.
  Anyone can download both signed DMGs from GitHub. Keep the product release
  stable so the in-app updater can discover it. Label Desktop experimental in
  the release notes. [Promote the Homebrew tap](#promote-the-homebrew-tap)
  with both the formula and cask. Keep the website, installer menu and agent
  instructions headless. The 0.10 site omits Mac download redirects too.
- `1` enables public distribution outside 0.10. Website promotion remains a
  separate change.

The manual `desktop-preview` dispatch always stays private, even with the
repository variable set to `preview`. Changing the variable cannot withdraw
already public downloads. Both architectures must pass signing and notarization
before any package publishes when desktop builds are enabled.

To retrieve private builds, set the environment secret `OMNESIS_DESKTOP_QA_PUBLIC_KEY` in the protected
`desktop-release` environment to one ASCII-armored OpenPGP **public** key with an
encryption subkey and a generic QA identity. Keep its private counterpart with the tester. Actions artifacts
on a public repository are readable by signed-in users. Only encrypted
`desktop-qa-arm64` and `desktop-qa-x64` downloads are retained for seven days.
Decrypt locally with `gpg --output installer.dmg --decrypt FILE.dmg.gpg` and
verify the signature, ticket and architecture before installation. A manual
`desktop-preview` follows the same privacy rule. Without a recipient it verifies
and discards the installers. A tagged QA run requires a recipient.

Desktop publication is an explicit additional channel. Set the repository variable
`OMNESIS_DESKTOP_RELEASE=1` only after signing and installed-app qualification.
Unset or `0` preserves the headless release flow. Unknown modes fail verification.
Enabling it requires both native architectures, not a best-effort subset. The
`desktop-release` GitHub environment should restrict permitted release refs and
require the organization's release approval. Its credentials are never exposed
to pull-request jobs or fork repositories.

Configure these public variables in that environment:

- `OMNESIS_DESKTOP_SIGNING_IDENTITY`: the certificate's 40-character SHA-1 identity.
- `OMNESIS_DESKTOP_TEAM_ID`: the Developer ID team identifier.
- `OMNESIS_DESKTOP_NOTARY_KEY_ID` and `OMNESIS_DESKTOP_NOTARY_ISSUER_ID`: the
  organization's App Store Connect API key and issuer identifiers.

Configure these protected environment secrets:

- `OMNESIS_DESKTOP_SIGNING_P12_BASE64`: the exported Developer ID Application
  certificate and private key, base64 encoded.
- `OMNESIS_DESKTOP_SIGNING_P12_PASSWORD`: that export's password.
- `OMNESIS_DESKTOP_NOTARY_PRIVATE_KEY`: the API key's PEM `.p8` contents.

Each architecture validates configuration before building, then validates the
actual imported signing identity/team and notarization credentials before any
package or image publication. Presence alone is not proof a credential works.
The build step has no signing secrets; the signing step uses a temporary private
Keychain, explicit tool access and explicit Keychain selectors. On disposable
GitHub-hosted runners only, the signing step prepends the temporary Keychain
to the user search list and checks the exact identity and team through both
lookup paths. Before signing the bundle, the script signs and strictly verifies
a disposable copy of the native runtime helper with the same Keychain, identity,
hardened runtime and timestamp options. Either failure stops packaging.
It restores the prior list during cleanup. The default Keychain
is unchanged. Signing failures expose fixed diagnostics,
not raw tool arguments. Cleanup removes only that attempt's signing material,
including after a failed credentialed step. No credential file, Keychain,
unsigned app or notarization transcript is uploaded as a release artifact.

Both native jobs build the verified tag revision using the pinned Node version,
production dependencies, strict native inventory and encrypted-runtime smoke.
The signed runtime is smoked again. App and DMG notarization, stapling and
verification are mandatory for this channel; the manual diagnostic packaging
mode without notarization cannot satisfy it. A failure on either architecture
blocks the following package/image jobs and GitHub Release publication.

After signing credentials are removed, each native runner verifies the final
DMG against its release manifest, signing team, stapled ticket and Gatekeeper.
It mounts the image read-only, copies the app into a private Applications
directory and detaches the volume. The installed app must pass signature,
version, architecture, ticket and Gatekeeper checks. Its bundled runtime
must open encrypted storage and reach the first-run welcome state using a
temporary home with telemetry disabled. Any failure stops publication.
This check does not launch the native window, grant permissions or exercise
an upgrade of an existing library. Record those checks separately.

The canonical attachments are
`Omnesis-X.Y.Z-macos-arm64.dmg` and `Omnesis-X.Y.Z-macos-x64.dmg`.
Each same-run artifact carries its version, source revision, architecture, byte
size and actual SHA-256. The release job independently verifies both files and
retains their checksums even when npm publication is disabled. It creates a
draft, uploads the complete attachment set, then checks GitHub's actual asset
sizes, uploaded states and SHA-256 digests before publishing. The desktop updater
continues to require that canonical filename, official URL and GitHub digest,
then independently assesses the downloaded application signature.

An interrupted upload leaves a draft, not a partially advertised desktop release.
Rerunning resumes matching attachments without overwriting them. Conflicting
assets or an absent GitHub digest refuse publication; investigate the draft
rather than replacing bytes silently. The conductor's `github-release --run`
recovery uses that run's recorded desktop policy, both successful native jobs
and the same artifact verification. It cannot bypass the desktop gate or
substitute today's repository setting for the run's policy. Older headless
release artifacts retain their existing recovery path.

There is no transaction across npm, GHCR and GitHub Releases. A later upload or
network failure can occur after packages/images were published; use the recorded
run and resumable commands to finish it. The desktop gate prevents an already
known missing installer/signing failure from starting those publications, not
all possible partial publication. Local `release version` stays offline and
never reads signing secrets or proves their validity. Pushing a stable tag or
explicitly dispatching its release remains the deliberate publication action.

The unsigned build and unit tests do not qualify Developer ID signing,
notarization, installed-app permissions, login, relocation or update/rollback.
Record the exact signed source/artifacts and test those separately before
announcing an installable release. No Mac App Store eligibility is implied.

### Verify a signed Mac update from the snapshot-based client

Use disposable Mac accounts with default library locations on both architectures.
Use only invented data, the isolated account fixture and a local relay. Keep
telemetry disabled. Verify the DMG digest against the release record and its
Developer ID signature and notarization ticket before opening it. Run the
following checks from a checkout with dependencies installed. Set
`OMNESIS_DESKTOP_TEAM_ID` from the trusted release configuration.

Start each case with a linked, encrypted library and an online collector.
Create the earlier completed update by installing a signed earlier build and
manually updating to 0.10.3 or 0.10.4. Keep its snapshot. Check that an
invented local note is searchable, record the collector identity and quit.
Save this disposable machine state for independent runs.

1. **Manual replacement**, starting separately on 0.10.3 and 0.10.4. With
   the app stopped, reproduce the leftover links in this fixture only.
   The commands deliberately fail if the fixture directory already exists.

   ```sh
   set -eu
   support="$HOME/Library/Application Support"
   epoch=$(shasum -a 256 /Applications/Omnesis.app/Contents/Resources/runtime/desktop-runtime.json | cut -d' ' -f1)
   case "$(uname -m)" in
     arm64) arch=arm64; triple=aarch64 ;;
     x86_64) arch=x64; triple=x86_64 ;;
     *) exit 1 ;;
   esac
   target="$support/Omnesis Desktop Runtime/runtime/$epoch/node_modules/@openai/codex-darwin-$arch/vendor/$triple-apple-darwin/bin/codex"
   test -x "$target"
   pool="$support/Omnesis Desktop/codex-home/tmp/arg0-macos"
   mkdir -p -m 700 "$pool"
   mkdir -m 700 "$pool/codex-arg0ABC123"
   for name in apply_patch applypatch; do ln -s "$target" "$pool/codex-arg0ABC123/$name"; done
   method=manual
   ```

2. **In-app update**. Start from the independent 0.10.4 state and set
   `method=in-app`. The original sender must offer a strictly newer signed
   release. Until then record this case as pending. The sender makes one
   recovery snapshot. The new reader must finish that same v1 operation.

For either case capture the starting state, then replace the app from the
verified DMG and choose **Finish Update**, or accept the in-app offer.
Wait for the app to report ready. Set `OMNESIS_EXPECTED_RUNTIME_SHA256`
to the SHA-256 of `Omnesis.app/Contents/Resources/runtime/desktop-runtime.json`
on the independently verified target image.

```sh
receipt=$(mktemp -d)/before.json
node scripts/desktop/verify-legacy-update.mjs before "$method" "$receipt"
# Perform the chosen update, then check the installed app.
node scripts/desktop/verify-legacy-update.mjs after "$method" "$receipt"
```

The verifier checks the installed signature, active runtime and completed
journal. Manual replacement must leave the existing snapshot list unchanged.
Separately confirm the same gateway library and collector resume, the earlier
note remains searchable and a new note syncs after relaunch. Preserve the
failure state for diagnosis. Never infer that reverting the app is safe after
the update journal advances. The portable desktop tests exercise a fixture
handoff and cannot establish that the signed app installed or relaunched.

## Native modules and the platform matrix

A global package install pulls the gateway, the collector and every provider, so
it pulls their native modules too. Whether a host needs a compiler depends on the
module and the platform:

| Module                                              | How it ships                                                                                                                                            | Needs a toolchain when                                                                                                                                                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `better-sqlite3`, `better-sqlite3-multiple-ciphers` | `prebuild-install` fetches a prebuilt binary from the project's GitHub releases, falling back to `node-gyp rebuild`                                     | the release has no asset for the platform/ABI, or GitHub is unreachable. **Linux musl (Alpine) has no prebuilt asset** and always compiles                                                                           |
| `@duckdb/node-api`                                  | depends on `@duckdb/node-bindings`, whose optional platform packages carry the binary (`{darwin,linux}-{arm64,x64}`)                                    | never — it does not build from source at all. There is **no musl package**, so Alpine is unsupported rather than slow                                                                                                |
| `@resvg/resvg-js`                                   | optional platform packages, including `linux-{arm64,x64}-musl`                                                                                          | never on the supported matrix                                                                                                                                                                                        |
| `sharp` (WhatsApp provider)                         | optional platform packages, including `linuxmusl-{arm64,x64}`                                                                                           | never on the supported matrix                                                                                                                                                                                        |
| `usearch`                                           | prebuilds for `darwin-arm64+x64`, `linux-arm64`, `linux-x64`, resolved by `node-gyp-build`                                                              | musl, where the glibc prebuild will not load and `node-gyp-build` falls through to a source build                                                                                                                    |
| `node-llama-cpp`                                    | optional platform packages plus a `postinstall`, covering `mac-arm64-metal`, `mac-x64`, `linux-{x64,arm64,armv7l,riscv64}` and the CUDA/Vulkan variants | no bundle matches the host, in which case it builds llama.cpp with cmake                                                                                                                                             |
| `smart-whisper` (optional)                          | no prebuilds — `node-gyp rebuild` on every install                                                                                                      | always, on every platform. It is an `optionalDependency`: a host without a toolchain, or with GCC 14 or later, which rejects its whisper.cpp source (#891), gets an install that skips it and no local transcription |

**Supported matrix:** macOS and Linux, `arm64` and `x64`. On glibc Linux and
macOS every required module resolves to a prebuilt binary, so a package install
needs a compiler only for the optional `smart-whisper` — and skips it, rather
than failing, when there is none or it cannot compile the addon. On **musl Linux (Alpine)** the package channel
is not supported at all: `@duckdb/node-api` ships no musl package and does not
build from source, so the gateway cannot run there however long you wait.
`better-sqlite3` and `usearch` additionally compile from source on musl. Windows
is unsupported.

Windows source-runtime validation uses an explicit native preparation step after
`node scripts/ci/npm-ci.mjs`: run `node scripts/ci/build-windows-usearch.mjs`
with the MSVC C++ toolchain available. This compiles the patched USearch binding
against the running Node's headers and proves atomic publication with live
mapped readers, Unicode paths, 64-bit file lengths and deterministic disposal.
The Windows wrapper rejects the unmodified prebuilt binding. This preparation
is separate from package installation; it does not provide a Windows installer
or change the supported package-release matrix above.

`@mtcute/node` (the experimental Telegram provider) declares `better-sqlite3@^12`.
A root `overrides` entry resolves it to the workspace's 13, so the lockfile holds
one `better-sqlite3` and no second native build; mtcute only calls
`sqlite3(filename, opts)` and `.pragma()`, both unchanged in 13. The provider
never uses mtcute's own SQLite storage either way. `npm ls` reports the
overridden edge as `invalid`, as it does for the existing `simple-git` override.

This is documented rather than solved. Publishing our own prebuilds for the
modules that lack them is a separate piece of work; until then the honest
statement is the table above.

## Verifying a release end-to-end without npmjs

Run a throwaway local registry and drive the real flow against it. This is the
same shape `install-smoke.yml` and the release workflow use:

```bash
# A registry that accepts the product graph and proxies third-party packages.
cat > /tmp/verdaccio.yml <<'CONF'
storage: /tmp/verdaccio-storage
uplinks: { npmjs: { url: https://registry.npmjs.org/ } }
packages:
  'omnesis': { access: $all, publish: $all }
  '@omnesis/*': { access: $all, publish: $all }
  '**': { access: $all, proxy: npmjs }
CONF
npx --yes verdaccio --listen 4873 --config /tmp/verdaccio.yml &
VERDACCIO_PID=$!

# npm publish sends an Authorization header even to a registry that never
# checks one, so a token has to exist; its value is irrelevant.
npm set //localhost:4873/:_authToken local
npm run build
npm run release:publish -- --registry http://localhost:4873 --tag latest --access public

export TESTHOME=/tmp/omnesis-testhome
mkdir -p "$TESTHOME/.npm-global"
echo '//localhost:4873/:_authToken=local' > "$TESTHOME/.npmrc"
HOME="$TESTHOME" NPM_CONFIG_PREFIX="$TESTHOME/.npm-global" \
  bash scripts/install.sh --method package --client-only --no-keyring \
    --registry http://localhost:4873
"$TESTHOME/.npm-global/bin/omnesis" --version
HOME="$TESTHOME" NPM_CONFIG_PREFIX="$TESTHOME/.npm-global" \
  "$TESTHOME/.npm-global/bin/omnesis" update --yes --registry http://localhost:4873

# `npm set` above wrote into your own ~/.npmrc — take it back out.
npm config delete //localhost:4873/:_authToken
kill "$VERDACCIO_PID"
rm -rf "$TESTHOME" /tmp/verdaccio-storage /tmp/verdaccio.yml
```

This exercises the transform, staging, native-module resolution, the compiled
worker entries, the `bin` shim, and the installer's package path — the exact
artifact users get. Bump the version and republish to watch `omnesis update`
advance rather than report that it is already current. Publish only from a
checkout whose version you are willing to have in the registry:
`release:publish` publishes whatever the manifests currently say.

For a release rehearsal, keep the registry persistent rather than deleting it
after this smoke test. Publish a stable version and install it into fresh
disposable environments for all four supported combinations: macOS and glibc
Linux on both `arm64` and `x64`. Leave those installations in place, then publish
the next stable release at least a week later and update the same cohort with the
same `--registry` flag. Start with empty npm and prebuild caches, make compiler,
Python, make, and CMake unavailable or fail through sentinel executables, and
explicitly load every required native module after installation. The optional
`smart-whisper` addon is expected to be absent when it cannot compile. Record any
combination not exercised as unverified rather than inferring it from another
architecture.

Beta rehearsal uses a disposable checkout with a real prerelease version; the
normal release conductor intentionally accepts stable versions only:

```bash
npx changeset pre enter beta
npx changeset version
npm run build
npm run release:publish -- \
  --registry https://packages.example.org --tag beta --access public
```

Publish the prerelease only under `beta` and verify that `latest` still resolves
the stable version. After the later stable publish, verify the inverse too:
`beta` must still resolve the prerelease.

To publish publicly to npmjs by hand, add the explicit access flag and override
(the workflow does this for you):

```bash
OMNESIS_ALLOW_PUBLIC_NPM_PUBLISH=1 npm run release:publish -- \
  --registry https://registry.npmjs.org \
  --access public
```
