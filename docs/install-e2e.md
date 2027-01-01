# Install and update lane

`.github/workflows/install-e2e.yml` installs Omnesis on real GitHub-hosted
machines, updates it, and rolls it back, with the daemons running under each
operating system's own service supervisor. Unit tests cover individual failure paths; the installer workflows run the
actual commands, native modules, services and updater against disposable
GitHub-hosted machines. They use invented data and never publish a release.

## What it covers

| Lane | Runner(s)                                                  | Runs on                                                                                            | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1   | `ubuntu-22.04`                                             | pull requests and pushes to `main` that touch the installer, updater, service code or dependencies | The candidate installs as release vN under systemd user units, on a PATH without Go: its build downloads the pinned Go toolchain and builds the gateway's Tailscale helper, which the gateway then offers, at every version below. Re-running `install.sh` hands off to `omnesis update` and lands vN+1: both daemons restarted, same collector device, same documents, a known document-search hit, no automatic backup, no new `omnesis doctor` failures. A vN+2 whose gateway exits at boot fails, rolls back to vN+1 and serves it again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| S2   | `macos-15`                                                 | relevant pull requests, twice daily, manual dispatch                                               | The same sequence under launchd in the login session, with the macOS Keychain holding the root key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| X1   | `ubuntu-22.04`                                             | same as S1, and changes to the uninstaller                                                         | The candidate installs under systemd user units with the installer's PATH line, syncs a vault, and `omnesis uninstall --dry-run` changes nothing. `omnesis uninstall --yes` removes both units, the checkout, the launcher, the lock helper and the PATH line, and keeps the config directory; installing again over it serves the same documents, collector device and search hit. `omnesis uninstall --yes --purge` then removes the data and logs, leaving nothing named for Omnesis in the home.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| X2   | `macos-15`                                                 | relevant pull requests, twice daily, manual dispatch                                               | The same sequence under launchd, with `--purge` also emptying the login keychain of `dev.omnesis` entries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| T1   | `ubuntu-24.04` gateway, `macos-15` collector               | twice daily, manual dispatch                                                                       | A fresh install on a tailnet with HTTPS certificates takes the Tailscale certificate branch; `curl` verifies it from the Mac without `-k`. The Mac runs the `--collector` line the gateway's installer printed and pairs over the MagicDNS name. The gateway adds an Obsidian folder on the Mac, syncs it and finds a note by keyword search.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| T2   | `ubuntu-24.04-arm` gateway, `macos-26` collector           | twice daily, manual dispatch                                                                       | Both machines install the newest real release with that release's own `install.sh`, pair and sync as in T1, then `omnesis update --fleet --yes --backup` on the gateway moves both to the candidate: the S1 identity and restart checks with an explicit pre-update backup on the gateway, every fleet device current, and on the Mac a restarted collector on the new version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| T3   | `ubuntu-24.04` Docker gateway, `macos-15` native collector | twice daily, manual tailnet dispatch                                                               | A locally built gateway image pairs with the actual Mac collector over verified HTTPS. A refused pin/code, fictional vault ingestion, native collector restart and container restart must preserve device, document and encrypted-state identity. No image is published.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D1   | `ubuntu-24.04`, Docker Engine                              | as S1, and changes to the image build (`Dockerfile`, `.dockerignore`)                              | Under a group-writable umask (Ubuntu's 002), this checkout's installer installs the newest published release's images (`--docker --combined`), then re-runs with `--build` and moves the install onto this checkout's images. A captured note and the collector device survive, and the compose file, install record, `.env`, keyring passphrase and the launcher's host records are 0600 (the config directory and `tls/` 0700). The doctor's permission check passes, and still passes after another command; its disk-encryption check reads the Docker host's. `omnesis backup list` lists without backing up, and `backup lsit` exits 2. A `sudo` install beside it is refused before it writes anything while this one keeps serving. `omnesis uninstall --yes` leaves no container and keeps the data. Then a fresh `sudo` install runs its daemons as 10001, owns its host records to that account, passes the permission check and uninstalls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| D2   | `macos-15-intel`, Colima                                   | twice daily, manual dispatch                                                                       | The D1 journey on a Mac, without the `sudo` steps and over the published images, so its CLI checks judge the newest published release (a fix merged since shows once it is released): the checkout's installer and launcher under Colima, which an Intel runner can start and an Apple Silicon one cannot (hosted Apple Silicon runners have no nested virtualization). `scripts/install-e2e/colima-up.sh` installs pinned Docker, Compose, Lima and Colima release binaries, starts the VM with one CPU and 4 GiB left to macOS, and restarts it once, after printing why, when a start fails. The runner's name resolution, on the Mac and in Colima's VM, has been out for over a minute at a time, longer than the installer's own registry retries (about 70 s for a lookup, 35 s for a pull), which are the right budget on a user's machine. So before each install that reads `ghcr.io` the lane waits up to ten minutes for it to answer, and before the first one it pulls the release the installer will choose into the VM, pulling again while the VM cannot look the registry up, so the installer finds the layers present; D1 keeps the pull from an empty daemon covered. While an outage lasts the lane prints the resolver configuration (and whether Colima changed it), each nameserver asked directly, and the VM's resolver. Pulling the images and the gateway's first boot are slow in that VM, so a passing run takes 30 to 60 minutes. Docker Desktop and OrbStack stay a manual check before a release. |
| U1   | `ubuntu-24.04`, `macos-15`                                 | Linux as S1; macOS as S2                                                                           | The newest release's dependencies are installed, the candidate is checked out over them and `npm ci` runs again, as that release's own updater does (`scripts/install-e2e/lockfile-upgrade.mjs`, install scripts skipped). A lockfile npm cannot reconcile over the previous tree would strand every source install on that release.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| F1   | `macos-15`                                                 | twice daily, manual dispatch (`lanes=service-node`)                                                | Two installs on one Mac stand in for two machines: a hand-started gateway under its own home directory, and a collector under launchd whose service was registered by a Node copied to a directory of its own, so its `PATH` has no npm. A fleet update is refused before the collector's checkout moves, the gateway is told which directory to put npm in, and the collector keeps running; with npm linked there the same fan-out lands and launchd restarts the collector. Then the collector's update record is left as a failed rollback leaves it and launchd restarts the service: it restores the last completed release itself and reconnects (`scripts/install-e2e/collector-service-node.sh`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

The scheduled full run starts at 02:23 and 14:23 UTC. Relevant pushes to
`main` run the Linux single-host, uninstall and lockfile-upgrade variants;
their macOS variants remain selected on relevant pull requests and run on the
scheduled sweeps or manual dispatch.

These lanes install the candidate's own CLI (T2 starts from the newest
release's own `install.sh`). The opposite pairing — this branch's `install.sh`
driving the newest released CLI, which is what omnesis.dev serves — is the
release-skew lane in `full-validation`
(`.github/workflows/installer-release-skew.yml`); see `docs/releasing.md`
§ Installer and release skew.

Every lane installs without an embedding model (`install.sh --no-model`);
embedding models are not what this lane tests. The search check is the
gateway's document search (`GET /documents/search`), which matches stored
content directly; `POST /search` finds nothing without a model (#117).

## Installer variants and failure recovery

`.github/workflows/installer-coverage.yml` is the read-only reusable workflow
selected by the full-validation affected planner. Relevant pull requests,
twice-daily scheduled sweeps and manual full runs perform a real Apple Silicon
Mac installation with `--client-only` and `--no-service`, isolated
home/configuration directories, actual foreground
processes and restart/identity checks. This lane is part of the required
full-validation verdict; a selected lane cannot silently skip.

The `install-e2e.yml` twice-daily run and its `lanes=all` manual dispatch
include the extended cases. A secret-free `lanes=coverage` dispatch runs these
cases alone:

| Journey                    | Coverage                                                                                                                                                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mac installation isolation | The source CLI and foreground gateway/collector run with invented documents, without registering services or altering unrelated launchd jobs. Identity and data survive process restarts.                                                             |
| Missing Node               | On a disposable hosted Mac, quarantine the actual installer-visible Node installation, exercise dependency setup, then restore the runner's original tools.                                                                                           |
| Missing Homebrew           | Quarantine the actual installer-visible Homebrew entry points and Node candidates. Require a clean, actionable refusal, restore the tools, and prove a successful retry.                                                                              |
| macOS compatibility        | Run the isolation journey on macOS 15 and 26 Apple Silicon and macOS 15 Intel, with actual OS/architecture assertions. Dependency-removal cases run on macOS 15 Apple Silicon.                                                                        |
| Interrupted updater        | A hosted Linux installation crosses real process interruption, unavailable Git remote, and a filled bounded test filesystem. Each case must prove the intended failure boundary, preserved encrypted identity and documents, then a successful retry. |

Mac cases have at most two matrix jobs active at once. Destructive dependency
cases refuse ordinary or self-hosted machines and use an exact quarantine
journal with cleanup traps. Disk exhaustion is confined to a small owned
filesystem; it never fills the runner's root disk. Results contain phase and
assertion summaries; credentials and raw private logs are not uploaded.

To validate extended coverage on a branch before merging, dispatch the existing
install workflow with its secret-free coverage selection:

```sh
gh workflow run install-e2e.yml --ref <branch> -f lanes=coverage
```

The extended installer workflow needs no secrets and can validate a branch.
T3 retains the separate tailnet environment's existing main/release-tag trust
restriction and therefore runs after the code reaches a trusted ref:

```sh
gh workflow run install-e2e.yml --ref main -f lanes=all
```

Hosted Apple Silicon runners do not support nested virtualization. These
journeys run directly on disposable hosted machines; they do not claim macOS
VM reboot, login-session, local-network permission, or physical-machine coverage.
No scenario calls a chat/agent model. Document assertions use raw document
lookup; no-model operation is not claimed to prove semantic search.

## How releases are made up

The lane never publishes anything. `scripts/install-e2e/fixture.mjs` mirrors
the checkout into a bare repository and the installer is pointed at it with
`OMNESIS_REPO_URL=file://…`. By default the candidate commit is tagged with its
own manifest version, so a fresh install's "newest stable release" is exactly
the code under test. A later release is one commit on top that moves every
lockstep `package.json` to the next version and is tagged `vX.Y.Z`; the code is
otherwise identical, unless `--break gateway-boot` makes the gateway exit
before it starts serving. T2 keeps the real release tags and publishes the
candidate as the next version.

## Running it

Single-host lanes run on any pull request that touches the paths listed in the
workflow, including pull requests from forks: they need no secrets. To run
every lane on `main` by hand:

```sh
gh workflow run install-e2e.yml --ref main -f lanes=all   # or single-host, docker, tailnet
```

The scripts install into `$HOME` and register real user services (the Docker
lanes also drive the machine's Docker daemon and install with `sudo`), so they
refuse to run outside CI. Their logic has unit tests beside them
(`scripts/install-e2e/*.test.mjs`).

A tailnet lane's two jobs find each other by node names that include the run
attempt, so re-run both jobs of a failed lane ("Re-run all jobs"), not only
the one that failed.

## Release gate

The release tag preflight (`npm run release -- tag`, or
`npm run release:preflight-tag -- v<version>` on its own) reads this
workflow's completed runs on `main` after it has confirmed the tagged commit's
green `full-validation` run, and refuses the tag when the newest full run (the
twice-daily schedule, or a dispatch with `lanes=all`) is red, or when a push run
newer than it is red. A cancelled run is passed over for the one before it. A
run whose only failed job is D2 does not refuse the tag: D2 installs the newest
published images, so it judges the release users already have, and the release
being tagged may be what fixes it; the preflight names the failed job instead.
With no full run yet the tag
proceeds with a warning; runs that cannot be read refuse it. After a fix on
`main`, `gh workflow run install-e2e.yml --ref main -f lanes=all` produces the
evidence that clears it. `--allow-failed-install-e2e` releases anyway, for an
emergency, and prints the failing run it overrode. It overrides only this
gate: a tag without a green `full-validation` run is refused regardless.

## Why the tailnet lanes never run on pull requests

T1, T2 and T3 join a tailnet reserved for CI. The job authenticates with workload
identity federation: GitHub issues it a short-lived OIDC token, and the tailnet
trusts only tokens for this repository's `tailnet-e2e` environment, which admits
only `main` and `v*` tags. Code from a pull request, a fork or any other branch
never reaches that environment, so it never gets a tailnet node. The nodes are
tagged, ephemeral and named per run (`omnesis-ci-gw-…`, `omnesis-ci-col-…`),
and the tailnet's policy lets them reach only each other. When the
environment's credential is absent the tailnet jobs skip with a notice.

The two jobs coordinate through a small HTTP mailbox the gateway job serves on
its tailnet address (`scripts/install-e2e/mailbox.mjs`): the join URL, the
certificate fingerprint, a pairing code, phase markers, and an `abort` key
either side posts when it fails, so the other stops waiting at once. Every
wait is time-boxed.

T1 and T2 get a real Let's Encrypt certificate through Tailscale, and that
service sometimes refuses orders for longer than the installer keeps trying
(three orders within about 90 seconds). The installer then finishes with a
self-signed certificate and says to run `omnesis tls provision`, so the gateway
job does that, up to three times over at most 16 minutes, and takes the join
URL and fingerprint from the CLI (`ts_recover_cert` in
`scripts/install-e2e/tailnet.sh`). It recovers only from a transient refusal
the installer itself had retried. A rate limit, any other error, or an installer
that never asked for a certificate fails the lane.

The two jobs of a lane rarely get runners at the same time: hosted macOS
runners can be queued for hours behind other workflows while Linux ones start
at once. So each job first waits, before it installs anything or joins the
tailnet, until its partner job is running (`scripts/install-e2e/partner.mjs`
reads the run's jobs through the Actions API), for up to four hours. A partner
that ended without ever running fails the job at once. Scheduled runs and a
dispatch of every lane share a concurrency group, so two full runs never
overlap.

The account's macOS runners are few and shared by every workflow, and GitHub
hands them out roughly in queue order. The collectors are queued after the
fixture job, a minute behind the run's other Mac lanes, which have no partner
and lose nothing by waiting. So in a full run every other Mac job (with the
Linux legs of the same matrices) first waits for the `tailnet-seated` job,
which ends once each collector has had a runner, and only then asks for a
runner itself. That job orders the run and never judges it: a collector that
gets no runner within the four hours still fails its pair, and the held jobs
then start anyway.

On the Mac, the Tailscale action points the system resolver at MagicDNS
(`100.100.100.100`) whenever the tailnet has MagicDNS on. The standalone
`tailscaled` forwards public names from there to the resolvers it last read
from `/etc/resolv.conf`, and reads that file again whenever a node joins or
leaves the tailnet; by then it lists only `100.100.100.100`, so every public
lookup fails and the runner loses npm, git and its own connection to GitHub.
The collector job therefore joins with `--accept-dns=false`, puts back the
DNS settings it saved before the action ran, and pins the gateway's MagicDNS
name in `/etc/hosts`. Both sides check that they can still resolve and reach
`registry.npmjs.org` and `github.com` after joining, and the collector checks
again right before its install, so a lost network fails in about a minute.

## Public logs

Actions logs and artifacts of this repository are public. The lane never
prints `tailscale status`, a pairing code, a token or a configuration
directory. Values it learns at run time — the tailnet's DNS suffix and
addresses, pairing codes, the probe token — are registered with
`::add-mask::`, and every diagnostic passes through
`scripts/install-e2e/redact.mjs` before it is printed.

The single-host and uninstall lanes run `scripts/install-e2e/host-sampler.sh`
beside them. Every 10 seconds it records the host's load, swap, paging and
memory-pressure counters, on macOS whether Spotlight indexes the system and
data volumes, and its largest and busiest processes by name, resident size,
CPU and thread count, with the supervised gateway and collector labelled; it
records no arguments, paths or environment. The samples are printed, through
the same redactor, after every run of those lanes, so a slow lane shows
whether the machine ran out of memory or CPU and which process took it.

The Docker single-host lanes and the Linux single-host lane install
`scripts/install-e2e/keep-core.sh` as the Docker host's core dump handler
(`scripts/install-e2e/docker-cores.sh`; the Docker host is Colima's VM on a
Mac). A gateway, collector or CLI that dies by a signal such as SIGSEGV, in a
container or under its service manager, leaves its core beside a copy of
every file it had mapped. After the lane, gdb reads them in a throwaway
container and prints the backtraces, registers and the memory behind each
frame (`scripts/ci/native-crash-stacks.sh`), through the same redactor.
Before the install, a node process made to segfault proves the capture works.

Every hosted Mac lane that boots a gateway turns Spotlight indexing off
(`sudo mdutil -a -i off`) before checkout. A hosted Mac has 3 vCPUs, and
Spotlight indexing the fresh install's `node_modules` and the gateway's
changing database and logs holds the load near 20 and deschedules the
gateway's main thread for seconds at a time.

Mac installer failures may print bounded, redacted installer tails after exact tool restoration. A first-cycle gateway health failure may also print up to 50 lines and 8192 bytes of its redacted startup log, before any collector or source starts. Collector logs and gateway logs after source setup stay private; uploaded artifacts remain sanitized result summaries only.
If that gateway exits with a segmentation-fault status, isolated native dependency probes may add fixed stage names and numeric exit/signal/timeout results to the sanitized summary. The probes load no model and discard process output.
The hosted Mac prerequisite tests set `HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1` to avoid cascading upgrades of unrelated image software. An absent `node@24` and its required dependencies still install through the real installer and Homebrew; original tool restoration remains mandatory.
Before hiding Node, the disposable hosted test explicitly updates Homebrew and verifies its engine contains the upstream OpenSSL sibling-lock fix. Preparation must succeed before any quarantine starts; automatic updates stay disabled during the actual missing-Node installation proof. This updates the package manager baseline rather than bypassing the real fresh Node install.

## Native vector diagnostics

A manual `lanes=vector-compat` dispatch diagnoses Intel vector-library compatibility on a single disposable `macos-15-intel` runner. It compares published USearch 2.26.3, 2.26.4 and 2.26.5 prebuilds with a source build of 2.26.4, first under Node 24.19.0 and then 24.22.1. The bounded child stages exercise capability detection, construction, size, finalization and real vector search with save/reload; they run no model.

This is a diagnostic collection lane, separate from scheduled/full installer validation and the release gate. A completed collection does not mean every candidate passed: the content-free result records each fixed case and its numeric outcomes, including crashes. Raw package/build/native process output is not uploaded. A selected fix must still pass the real Intel gateway/collector installation journey and the normal required checks.

```sh
gh workflow run install-e2e.yml --ref <branch> -f lanes=vector-compat
```
