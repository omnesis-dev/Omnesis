# Native desktop application

The macOS application is a native presentation layer over the existing gateway,
collector and HTTPS product APIs. Its managed-install profile adds account-first
setup, automatic encryption and local search-model selection. The source, npm,
Docker and mobile installation paths retain their existing defaults. The
Windows and Linux applications run the same TypeScript orchestration for account
enrollment, installation policy and recovery; unless a section says otherwise it
describes macOS, and "The runtime on Linux and Windows" records what differs.

This document records the architecture, research decisions and verification
obligations. A component's presence in the tree does not prove its complete
packaged application workflow. The sections below distinguish implemented
building blocks from integration and qualification requirements.

## Boundaries

The desktop runtime lives in `packages/cli/src/desktop/`. The native macOS shell
lives in `desktop/src/Omnesis.Desktop.MacOS/`. Local lifecycle operations use the bundled runtime; normal
source, search, device and conversation operations use gateway HTTPS APIs.
Source-specific setup remains described by the provider registry. Native code
must render the generic source protocol rather than branch on provider names.

`profile.ts` derives an application-owned config directory, service instance
and Keychain namespace. `bootstrap.ts` journals setup through claimed,
protected and configured phases. It rejects an occupied directory without its
ownership journal, serializes bootstrap with the existing process-identity
lease, and requires encryption before writing a working configuration.
Interrupted setup resumes the same identity. An existing setup cannot silently
change its library-hosting role.

For a new home on a selected local APFS volume, the app releases the idle
helper, publishes a private location record in the default profile and
reopens the bridge and helper with the new identity. Both runtimes check the
record against a matching identity inside the chosen folder. The profile and
its sibling bootstrap directory share that folder so restore swaps and
snapshots stay on the library volume. The code cache, application archives
and logs stay on the Mac. Losing the volume blocks startup until the original
folder returns at the same path.

`protocol.ts` implements bounded JSON-line framing and serializes lifecycle
commands. Interactive responses and cancellation bypass that queue so a prompt
cannot deadlock the operation waiting for it. Requests and interaction
responses are validated at the boundary. Unexpected errors have content-free
responses; raw exception text and credentials must not become diagnostics.
`RuntimeBridge.swift` launches the bundled Node and compiled CLI directly,
without invoking a shell or locating a system installation.

Native prompt controls retain the interaction ID they rendered. A replaced or
dismissed prompt cannot answer, cancel or open a link for the current native
prompt. Cancellation of a matching prompt retains the existing whole-operation
abort behavior; this does not change the runtime protocol.

Native draft callbacks carry their observed API context and pending request ID.
They require the captured context to remain current and the same request to
remain pending before changing the chat or consuming that request. A callback
for an older observation cannot adopt a replacement library or draft. A request
without a current library remains pending; preparing a local draft never sends it.

The phone setup presentation owns its entire code-creation task, including the
connection lookup. Done retires that presentation synchronously, cancels its
producer and joins it before the existing unused-code cleanup. Disappearance
keeps an idempotent fallback bound to the model captured while rendering;
cleanup still uses only the exact code and API that issued it. Closing this
sheet does not retire the library context or cancel another panel's work.

Presentation and lifecycle authority have separate responsibilities:

| Owner                    | Responsibilities                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Native shell             | SwiftUI windows, menu bar, system dialogs, App Intents/Spotlight, opening browser flows, platform permission guidance                        |
| Portable desktop runtime | Setup journal, owned paths/processes, discovery/enrollment orchestration, persisted resource recommendations, service restart/removal policy |
| Existing gateway         | Sources, search, conversations, models, device approval, permissions, resource admission and data retention                                  |
| Existing collector       | Provider authentication and synchronization using existing scoped credentials                                                                |

A desktop process must never adopt or stop an unrelated headless instance.
Backup restore can move data to a different computer while retaining the
destination's identity. A transparent handoff of the original gateway identity
and client grants would require a separate design. A second app joins the same
library while retaining its own local collection and interactive authorities.

Before creating a managed installation, the bridge looks only at file metadata
for the default command-line profile’s gateway database, collector token and headless setup journal.
Any of these regular files supplies a display hint. Missing, inaccessible, symlinked
or custom locations can go undetected. The hint selects sign-in as the primary
action and defaults to using the library without collecting. It supplies no
identity or authorization. Account discovery, approval and the authenticated
encryption check still apply. The user can choose a separate, empty library.

### Changing how a Mac accesses a library

Keep the current gateway running. Sign in from the other client and select
the existing home. The gateway keeps the library, device records and source
history. Each client receives its own grant. Leave collection off unless the
user chooses to add this Mac. Moving an individual source requires the
existing source move flow and confirmation of the same account.

A package release journal, even for the same version and role, cannot transfer
ownership to Desktop. It records no proof of the app’s Keychain namespace,
process authority or active signed runtime. Conversely the Desktop journal
reserves the profile for the app as soon as setup begins. The headless setup,
update and uninstall commands must respect it even before the runtime
declaration appears. A mixed profile requires repair by its original owner.
A damaged or foreign declaration must never be overwritten to claim the profile.

A future transfer of the home requires cooperation from both owners. Under
the same setup lease, the old owner would need to stop and retire its services,
prove exclusive access and produce a verified backup bound to the library
identity, role, storage revision and current version. The receiving owner
must verify compatibility and key access, rewrap protected material in its
own namespace and verify the same gateway, collector and device identities
offline. Desktop must verify its signed runtime before opening the stores.
Commit the owner change once, with a durable recovery record. Before commit
only the old owner may resume. After the new runtime writes, recover forward
or restore the verified backup. Neither current journal carries that proof.

## Encryption and ownership

`packages/core/src/secret-store.ts` resolves the OS secret store and supports
`OMNESIS_SECRET_SERVICE` as an additive namespace selector. Explicit service
options override the environment. With no selector, the existing
`dev.omnesis` identity remains unchanged. Synchronous and asynchronous readers
must resolve the same service; `KEYRING_ENV_KEYS` forwards that identity to
restricted child processes.

The managed profile derives a dedicated service from its resolved config path.
A desktop purge therefore cannot remove the headless installation's root key.
`packages/cli/src/uninstall/keyring-purge.ts` retains a custom service root by
default, because an arbitrary namespace may be shared by other directories.
Deleting an exclusively app-owned root requires the caller's ownership proof.
The full CLI uninstall sweep uses the effective namespace rather than a
hardcoded service name.

The existing encryption mechanism supplies the durable protection:

- `packages/core/src/storage-keys.ts` generates random per-store keys and wraps
  them with the installation root key using authenticated encryption.
- `packages/core/src/secure-marker.ts` binds required-encryption markers to that
  key and mirrors their state in the keyring to detect accidental deletion.
- `packages/gateway/src/storage-encryption.ts` resolves encrypted live stores
  before they open and refuses an unavailable required key.
- `packages/gateway/src/sqlite-encryption.ts` handles a plaintext store by
  checkpointing, encrypting a copy, synchronizing it and atomically replacing
  the original. A blocked checkpoint is a failure, not permission to lose WAL
  commits.
- Provider store keys belong to the collector's existing encryption contract.
- Managed gateway owner identities, relay sessions and ACME account/TLS keys
  use the same scoped secret-file protection. Exclusive owner-key publication
  writes ciphertext only; session preparation keeps the final cancellation
  fence immediately before publication. Managed certificate creation passes
  an in-memory key through a fixed OS pipe to OpenSSL without a private-key
  staging file. Ordinary headless credential formats remain compatible.

Fresh desktop setup must establish the root key and both encryption-required
markers before starting an ingesting process. A locked Keychain is a recovery
state; a retry must never replace a missing key or create a plaintext fallback.
Recovery export needs a deliberate, understandable UI and must not be written
to logs. The existing CLI security wizard in `commands/secure.ts` provides the
ordering reference for backup, recovery escrow and an existing-store migration.

The current macOS secret-store adapter invokes `/usr/bin/security`; its write
API has transient process-argument exposure, explicitly reported in its status.
A direct native Keychain bridge can remove that exposure, but requires a
consistent reader/child-process access contract and cannot silently create a
second key identity.

Storage encryption and encrypted gateway transport do not conceal retrieved
material from a configured cloud model provider. Model setup must explain that
boundary without claiming that cloud inference keeps prompts on the computer.

## Accounts, discovery and transport

`discovery.ts` reuses the relay's existing desktop authorization and account
gateway list. Discovery credentials only list candidate homes; they cannot
become collection or interactive credentials. An unavailable or malformed
account directory is an error. Existing users confirm the named library even
when the directory lists only one. Its id and origin are checked again on enrollment.
An offline selection cannot create a local installation. A verified empty directory
offers first-home setup. Creating a separate library is an explicit choice,
and the first-time creation path explains the distinction before preparing storage.

`enrollment.ts` uses the existing `pairAccountDevice` flow and keeps interactive
and collector grants separate. The person chooses a home once; collector enrollment
is constrained to the approved interactive role's canonical origin and SPKI before
any gateway challenge or grant request. Legacy pairings without a saved SPKI use
the exact saved certificate fingerprint; a present invalid SPKI never falls back.
An absent, ambiguous or changed identity fails before enrollment, including a
directory containing only another home. Offline status never selects a sibling.
The two roles still require independent authorization and comparison approvals.
Each role can be persisted independently so cancellation during the second
enrollment does not discard the first role. Default headless and Google selection
remain unchanged without the optional constraint. Browser actions, choice prompts
and comparison responses remain abort-aware.

A joined Mac whose interactive grant receives a verified HTTP 401 exposes a
display-only `pairingRepairRequired` state. Sign In Again supplies the explicit
`connect { intent: "existing" }` gesture. The controller rechecks the saved grant,
enrolls with the retained interactive key and pinned home, and obtains the
gateway's ordinary approval before publishing the replacement grant. Automatic
connect and status stay noninteractive. TLS failures, HTTP 403 and ordinary
transport outages retain their existing refusals. The collector's independent
key and grant, source identities and cursors survive the interactive repair.

Account discovery, Bonjour and transport selection have different trust roles:

- The account directory supplies authenticated candidates, subject to the
  gateway's own existing device approval and confirmed-sign-in rules.
- Bonjour is a proximity hint. A discovered hostname or service advertisement
  cannot mint trust, grant a token or select another account's library.
- A local address may replace a relay transport only after proving the same
  gateway identity with the existing authenticated transport. Address changes
  cannot weaken TLS or switch the selected library.
- The relay hostname is the stable address shown for phone pairing and agent
  connections. Routine setup does not require selecting an IP address.

The managed home keeps its primary HTTPS listener on loopback. After account linking,
the Mac or Linux daemon also accepts private peers on the first physical RFC 1918 IPv4
address at the same port. The listener hands the original socket to the same TLS
server, preserving the remote address, SNI, device authorization and upgrade checks.
Only a successfully bound address is advertised. Unlinking, losing the interface
or stopping the gateway withdraws the advertisement and closes direct sockets.
A failed bind leaves the loopback listener and relay available. A relay outage
does not remove a saved account link. No headless service opts into this listener.
A library kept on Windows has neither the listener nor the advertisement, because
both need a firewall rule that only an administrator can add. Its joined computers
reach it through the relay, on the same network too.

On macOS the native background helper owns the Bonjour browser. Its private,
signed-client-only cache query carries bounded ephemeral numeric addresses and
ports; it carries no credential or trusted gateway selection. The interactive
controller reads through its fixed DATA-free native adapter. The collector asks
its exact retained daemon parent over existing child IPC, keeping its DATA scope
out of native lifecycle control. Each role separately uses its saved gateway
certificate/SPKI and token to fetch authenticated direct-address metadata. Raw
advertisements appear only in the transient dial list; only that gateway's
response can reach the paired-record credential CAS. Known and discovered dials
rotate fairly within existing connection budgets. Unsupported gateways and
ordinary headless behavior retain their existing paths.

The daemon starts its collector only after its own connection reports that the
library is encrypted. That connection reads the same nearby addresses, so a library
that moved can be found before there is a collector to ask for them.

Linux and Windows have no such helper and keep no browser open. The controller, the
daemon and its collector's parent channel each run a search of at most two seconds
(`findNearbyServices` in core), no more than once in 30 seconds and only while a
connection asks for addresses. On Linux it speaks multicast DNS itself and needs no
Avahi. On Windows it asks the system's DNS client through the native worker, which
opens no socket, so Windows Firewall neither asks the owner nor gains a rule. Only the private address and port
of a compatible announcement leave the search, and they enter the same transient
dial list as on macOS. A computer that cannot search reports "not available" and
keeps every other route.

Browser cancellation invalidates cached generations before native ref teardown.
A timed-out close retains its provider, callback contexts, runtime lease and
helper owner until physical closure is proved. Explicit shutdown of a joined
daemon additionally requires its cooperative clean exit after its query channels
join; merely killing the parent cannot certify its query cohort. Trash
preparation uses that same retained drain before launching retirement, and an
explicit shutdown wins a concurrent preparation. Installed signing, Local
Network prompt attribution, allow/deny/revoke and login behavior require native
GUI acceptance; source tests do not qualify those OS observations.

Existing mobile and collector enrollment security must remain authoritative.
No new desktop account shortcut can bypass gateway-origin passkey confirmation,
step-up protection, comparison approval, nonce purpose or revocation. Existing
cloud-relay enrollment E2E suites are the regression reference.

## Services, updates and removal

`packages/cli/src/service/` already separates pure service definitions from
platform supervision. `units.ts` produces named LaunchAgents and systemd units;
`supervisor.ts` wraps service-manager commands through injectable runners.
`packages/core/src/service-paths.ts` is the naming contract shared with doctor.
Gateway work runs at the existing interactive service priority, while collection
uses background priority. Preserve the shutdown drain budget and restart
backoff; do not stack competing keep-alive loops.

Apple's `SMAppService` is the modern interface for app-bundled login items and
LaunchAgents on supported macOS versions. Its native adapter must surface
registration approval or disabled background items, rather than silently
replacing a headless service definition. Service registration, crash recovery,
app termination and login restart require packaged-app qualification.

The managed macOS launch contract uses the verified native background helper as
the daemon's sole parent. Portable controllers use a fixed native start client;
a native failure cannot fall back to detached Node. The daemon verifies its
captured scope, epoch and lifetime pipe through a fixed native signed-parent
check before admission, then announces ownership only after its runtime lease,
intent checks and private control listener are ready. That frame does not prove
gateway health, collector authentication or source permissions. Closing the
helper's lifetime pipe aborts and drains the exact owned children. Restore
startup forwards only its existing activation tuple after destructive leases
have been released. Ordinary source/Linux adapters retain their explicit launch
path. Signed packaged launch and TCC attribution need their own qualification;
this transport contract alone does not identify an FDA permission target.

An authenticated helper with a different owned runtime or installation generation
leaves setup incomplete while the data-free controller remains available for
recovery. Explicit setup, connection or update handoff can replace that binding
only after the portable lifecycle policy validates its durable update or completed
erase records and releases destructive leases. The native handoff drains the
exact verified helper before starting and checking its replacement. Ordinary
status, start and restart operations never perform an implicit rebind, and a
missing or unauthenticated helper is not evidence authorizing replacement.

A manual Finder replacement can invalidate peer verification before HELLO.
On this failure a running helper checks its own executable at its original
canonical path. If a different regular executable occupies it, the helper
requests its own normal shutdown and drains its child. It never dispatches
the refused request. The app can wait for the exact opened helper to exit,
then open the installed helper once and repeat all identity, signature and
ownership checks. A live unverified process is never sent a termination signal.
An older helper without this self-check can require a logout and login.

The runtime code epoch and the watched installed application are separate identities.
Normal replacement follows the actual signed Main application's process ancestry;
retained rollback code preserves the prior helper's verified application object
through the existing authenticated control endpoint. An archived helper stays
metadata-only until the exact signed rebind client attaches that object. File
identity and canonical Trash resolution prevent a different copy or path alias
from becoming uninstall authority. Registration is followed by a coordinated
object/path/epoch check before the helper admits a daemon; obsolete registration
callbacks cannot alter the replacement. An explicit same-code origin repair may
recover an idle authenticated helper only after portable ownership/intent checks,
verified installed-Main provenance and kernel proof that any prior handoff client
has exited. A matching scope and epoch alone do not prove origin attachment. A retained rollback may serve recovered data
while still requiring installation of that recovered version: an enabled login
item alone does not prove the next login will run it. Signed origin handoff,
Finder replacement, Trash and login behavior still require packaged qualification.

Updates to the native app and bundled daemons must move together. The existing
source/npm/Docker updater in `packages/cli/src/update/` is the reference for
compatibility preflight, locking, draining and migration backup; it is not a
native app updater. A desktop updater must verify the signed replacement,
keep the prior application until replacement succeeds, and respect forward-only
database migrations. Never use a native app install as permission to run npm
update or git operations against an independent headless installation.

The portable update controller exposes one deliberate application action. A
release's `updateApply` downloads and verifies its installer before switching
applications. Signed installer metadata must declare `handoffVersion: 2` before
staging a downloaded update. An older reader that requires a snapshot cannot
consume the snapshot-free journal, even if its release version is higher. `updateApplyCurrent` verifies an app already replaced on disk,
switches the active epoch and restarts. Progress crosses the private bridge.
Cancellation remains available until collection pauses.

Desktop updates do not scan or copy the library. Make a personal backup before
updating if you need one. The native `update-snapshot` operation retains its wire
name and exclusive lock. It checks the write reserve and records `quiesced` in
the update journal with `handoffVersion: 2` and a null backup. A failed switch
can resume the previous app until the candidate claims the library. The claim
is recorded before migration. From then on this update only permits forward
recovery, even if startup fails. Older journals retain their mandatory snapshot
checks and explicit restore flow. Manual backup and restore remain available.

An external distributor such as a Homebrew cask must deliver the same signed
application and leave its managed data and login item alone. A formula that
installs the command-line tools is a separate headless installation. A changed
runtime at the same product version triggers signature verification and a
controlled restart on launch. The app attempts the switch once and offers
a manual retry after interruption. An older replacement is rejected before staging or
contacting a joined Mac’s home. An unchanged runtime needs no data transition.

Debug shells and background helpers set `NODE_ENV=development` for their native
children, preserving an explicit `test` mode. The value survives the native and
portable environment isolation and vetoes production installation telemetry even
when the bundled CLI has the published package layout. Release launch policy is
unchanged; development QA does not modify the library's telemetry preferences.

A held home library has no running gateway. Preparation reads the persisted
installation, encryption requirements, verified previous-runtime metadata and
free disk space for code and library writes. Marker presence is a
requirement check, not proof that stores opened with encryption. Completion
still requires the real protected ready state and the candidate's claimed epoch.
Connected Macs continue to verify their home gateway's live protocol.

Retained code always needs a complete same-team seal and matching runtime
identity. A genuinely compiled Debug app can exercise development-signed retained
code without Gatekeeper's distribution assessment. Release retains that
assessment, and downloaded installers keep their unconditional distribution
checks in both configurations. CI retains distinct unsigned Release and Debug
build inputs; neither is a signed or notarized release.

On Mac, Settings → General → Maintenance opens the web portal for both local
and remote libraries. The local gateway issues a single-use sign-in code.
A joined Mac opens the portal without a code and leaves sign-in to the browser.
Manage experimental features in the portal. Removing a joined installation
offers to keep or erase only local data and saved connections. Both choices
leave the remote library intact. **Reset this Mac** on a joined installation
uses the same confirmed local erase. Only a completed erase with the saved keys
cleared enables **Set Up Omnesis Again** for a new installation. The bridge
checks the erase receipt and Keychain again before publishing a new identity.
Setup resumes in a new application process.

Removal follows explicit ownership rather than process names. Stop and
unregister only owned services, await drain and process exit, then remove
app-owned runtime/cache artifacts. Keep library data by default. A separate
confirmed erase action removes only the proven managed directory and its
exclusive Keychain namespace. Explain what happens to the library on other
computers and revoke only the app's own collection/interactive credentials.
Deleting or retaining data must be tested across interrupted removal and a
concurrent second installation.

The portable desktop removal service persists retirement outside the data root
before requesting daemon stop. It then acquires runtime, component and gateway
store leases before deleting anything. The default keeps the library and keys;
automatic login startup stays retired until an explicit reconnect. Erase binds
confirmation to the ownership journal and root inode, deletes owned data first,
then clears its exclusive Keychain namespace. Interrupted key cleanup remains
an explicit pending operation. Credential publication and transport hint writes
share the external installation lease and recheck retirement before writing.
The native bridge starts its embedded observer independently of the login
preference. The helper stays resident after a daemon exits, presents its own
application to Finder's file coordination, and preserves service across ordinary
moves. Moving that application to the user's Trash or deleting it requests
`desktop system-retire`: keep-data retirement followed by the same actual store
leases. Pending update/restore operations are quiesced without replacing their
recovery intent. Packaged Finder callbacks, service registration and final Trash
interaction still require native qualification.

Once a helper has frozen its preparation gate for Trash, restoring the app does
not reopen that helper. It cancels any pending retirement launch and requests the
same joined helper shutdown. Opening the restored app and choosing Retry can
attach a fresh helper; durable retirement and recovery intent remain authoritative.
The terminal-helper policy does not erase the library or undo an explicit erase.

## The runtime on Linux and Windows

The Linux and Windows applications are experimental. No release builds or
publishes them, npm does not receive `@omnesis/desktop-ui`, and the public
website does not mention them. Build a package with the commands below to try
one. An installed application still looks for a newer release, and treats one
without an installer for its system as no update.

`packages/cli/src/desktop/platform/` holds everything the runtime decides by
system: folders, secret store, control endpoint, who replaces application code,
whether the library may be offered on the local network, installer names and
the wording of messages. Bridge commands and their results are the same on
every system. Only tests running from source can select another system's rules,
with `OMNESIS_DESKTOP_TEST_PLATFORM`.

|                    | Linux                                                    | Windows                                                         |
| ------------------ | -------------------------------------------------------- | --------------------------------------------------------------- |
| Library            | `$XDG_DATA_HOME/omnesis-desktop`                         | `%LOCALAPPDATA%\Omnesis Desktop`                                |
| Logs               | `$XDG_STATE_HOME/omnesis-desktop/logs`                   | `%LOCALAPPDATA%\Omnesis Desktop Logs`                           |
| Root key           | Secret Service, `login` collection                       | Credential Manager, this account and computer only              |
| ChatGPT sign-in    | Secret Service, one entry                                | An encrypted file in the library; its key in Credential Manager |
| Control endpoint   | Unix socket in a private folder under `$XDG_RUNTIME_DIR` | Named pipe with a random name recorded in the profile           |
| Background service | `omnesis-desktop-<id>.service` of the user's systemd     | A keeper process, started at sign-in by the `Run` key           |
| Local network      | Finds a library and offers its own                       | Finds a library, but offers none: that needs a firewall rule    |
| Private files      | Mode bits, owner and `O_NOFOLLOW`                        | Access lists checked through `packages/platform`                |

None of these names collides with a headless installation, whose service, data
and keys the desktop never reads or stops.

A missing or locked login keyring is a recovery state. Commands the owner
starts may open the desktop's unlock prompt once. The background service polls
the store without prompting and starts the library when it opens. Nothing falls
back to a file or a plaintext store. Secret Service has no atomic
create-if-absent, so exclusive creation relies on the installation lease.

A ChatGPT sign-in is longer than the 2,560 bytes one Credential Manager entry
holds, so on Windows Codex runs with `secret_auth_storage`. Its own logout keeps
the file's key: signing out in Omnesis and erasing the library delete it.

Where systemd does not manage the home folder, a detached keeper runs the
daemon. It restarts a failed daemon and survives the app, but does not start
at login.

### What macOS guarantees and these systems do not

On macOS a signed launcher and kernel locks prove which code opens the library.
On Linux and Windows a package or installer owns one runtime folder, and the
system's protection of that folder is the protection of the code. The runtime
relies on its own leases:

- `desktop-runtime.json` beside the bundled Node identifies the build. Its
  digest is the code epoch recorded for the library.
- Erase, restore and rollback run in a separate process whose arguments bind it
  to one operation. It holds the installation, runtime and gateway leases.
  Another program of the same account that ignores those leases is not
  excluded, as the kernel lock on macOS would exclude it.
- An installer may replace the folder while the daemon runs. The daemon notices
  within about 30 seconds, drains its children and starts again from the new
  code. A module loaded for the first time inside that window can come from the
  new version.
- An app left open while its files are replaced never takes the library back.
  Its state then reports `pending: "relaunch"` and its update status
  `application-relaunch` until it is opened again.
- Code older than the version that last opened the library refuses to start.
- A new version found by the daily check is offered once, by a card in the
  bottom right corner of the page. Closing the card is an answer for that
  version; Settings › Updates still offers it.
- There is no archive of earlier application versions, so an update cannot be
  rolled back to one. Back up the library before updating if you need to return.
- The updater downloads the release installer, checks it against the digest
  GitHub publishes for it and hands it to the system. The native shell must
  check the publisher's signature before opening it.

The packages leave out llama.cpp's CUDA builds, 625 MB of each x64 download
that only NVIDIA cards could use. The loader passes over a build that is not
installed and takes the Vulkan one, which runs on those cards too, or the
processor's.

The package must keep the runtime at a stable path with `node`,
`desktop-runtime.json` and `desktop-update.json` in one folder, and change
`desktop-runtime.json` in every build. The Windows installer runs
`omnesis desktop system-stop` before it replaces files, because Windows does
not replace a running executable, and `system-start` afterwards when only the
background service ran. The app must start its interface process
outside any job object that forbids breakaway, or the background service ends
with the window.

Node trusts the system's certificate store beside its own list on both systems,
as on macOS, so antivirus programs and company networks that inspect HTTPS do
not break it.

Library folders on Windows must be on a local volume that keeps access lists.
Network drives and FAT volumes are refused.

Every private-file operation runs in a helper process, so that a check of an
access list and the change it allows happen on one open handle. A package
carries that helper compiled as `omnesis-worker.exe` beside `node.exe`, written
by `scripts/desktop/windows/build-worker.mjs` with the digests of the sources it
came from. A source checkout, or a folder whose digests do not match, compiles
the same sources through PowerShell instead: the first operation of each
process then takes seconds, and much longer when an x64 PowerShell runs in
emulation.

The application opens at sign-in unless its owner says otherwise. A new library
turns this on once; afterwards the choice in Settings, or in the system's own
settings, is left alone. Removing Omnesis turns it off.

What runs in the background has a start of its own. On Windows its owner can turn
that off too, in the list of apps that start at sign-in, and Omnesis never turns it
back on. While neither starts, Setup says so and opens that list. On Linux the
application enables its systemd unit again each time it starts the library.

### How the applications are exercised

`linux-desktop.yml` and `windows-desktop.yml` run the real applications on
GitHub-hosted runners in these ways:

- **Journeys** (`packages/desktop-ui/journeys`) use the application with the
  pointer and the keyboard against a synthetic library, from a computer without
  Omnesis to removing it. They also use the desktop around the window: the tray
  icon, the notifications and the launcher's shortcuts. Every area that
  `surfaces/journeys` gives these applications is in a journey, or has its
  reason in `unplayed.ts`; a unit test fails otherwise.
- **Roles** (`packages/desktop-ui/journeys/journeys/roles.ts`) set the
  application up as each thing a computer can be: the one that keeps the
  library, one that collects for the library of another computer, and one that
  only uses it. They also move it between these roles, turn the other
  computer's library off and on, confirm a change with a passkey, and on Linux
  let a second computer in. The account, relay, certificates and other computers are
  real programs on the same runner.
- **Every window** (`packages/desktop-ui/scenes`) records each distinct window
  that the interface's unit tests draw, then has the application draw them all,
  in light and dark. It fails when a window cannot be drawn or the toolkit
  complains, and uploads one picture of each. A new screen is covered once a
  unit test opens it.

`packages/desktop-ui/journeys/README.md` says how to run them.

The Mac application is SwiftUI and has journeys of its own, XCUITests in
`desktop/src/Omnesis.Desktop.MacOS/Journeys`. They meet the same account, relay and other
computers as the roles above (see `desktop/src/Omnesis.Desktop.MacOS/README.md`).

### The Linux package

`scripts/desktop/linux/` builds `Omnesis-X.Y.Z-linux-<arm64|x64>.deb`, which
installs the Debian package `omnesis-desktop` on Ubuntu 24.04, Debian 13 and
newer systems. Build each architecture on a machine of that architecture, on
the oldest supported system, with the .NET SDK of `desktop/global.json`:

```bash
node scripts/desktop/linux/prepare-runtime.mjs --out /tmp/runtime --cache /tmp/runtime-cache
node scripts/desktop/linux/publish-shell.mjs --out /tmp/shell
node scripts/desktop/linux/package.mjs --runtime /tmp/runtime --shell /tmp/shell --out /tmp/package
```

`prepare-runtime.mjs` shares its assembly with every other runtime
(`scripts/runtime/assemble-runtime.mjs`) and starts the result before it
returns. `package.mjs` refuses binaries for another processor and a runtime
that changed after it was built. The same inputs give the same file. Pass
`--revision` to repackage one product version, and `--automation` to
`publish-shell.mjs` for an application that the journey suite can drive.

| Path                                     | Contents                                                       |
| ---------------------------------------- | -------------------------------------------------------------- |
| `/usr/lib/omnesis-desktop`               | The GTK application with its own .NET                          |
| `/usr/lib/omnesis-desktop/runtime`       | Node, the compiled packages, the two manifests and `omnesis`   |
| `/usr/bin/omnesis-desktop`               | Link to the application; `omnesis` stays the headless command  |
| `/usr/share/applications`, `dbus-1`, ... | Files of `desktop/packaging/linux` under `dev.omnesis.Omnesis` |

The application id, its D-Bus name, the icon and the files in
`desktop/packaging/linux` share one name. The desktop starts the application
over D-Bus, so the names in the desktop entry's `Actions` must be actions of
the application; `verify-installed.mjs` asks the running application for them.

The package has no maintainer scripts. dpkg's triggers register the desktop
files. The background service belongs to each user's own systemd manager, and
the runtime writes, updates and removes its unit. After an upgrade the service
restarts itself, as described above. After a removal it stops, its unit has
nothing to run, and the library stays.

`scripts/desktop/linux/verify-package.sh <package.deb>` installs a package,
checks it as an ordinary account and removes it. It changes the system it runs
on, so use a disposable machine or container. `linux-desktop.yml` runs it on
Ubuntu 24.04 and in a Debian 13 container, after lintian.

### The Windows installer

`scripts/desktop/windows/` builds `Omnesis-X.Y.Z-windows-<arm64|x64>.exe` with
Inno Setup, which it downloads at a pinned version and checksum. It needs
Windows, the x64 Node of `scripts/desktop/node-runtime.json`, the Visual Studio
C++ tools and the .NET SDK of `desktop/global.json`:

```powershell
node scripts/desktop/windows/prepare-runtime.mjs --out C:\build\runtime --cache C:\build\cache
node scripts/desktop/windows/publish-shell.mjs --out C:\build\shell --arch arm64
node scripts/desktop/windows/package.mjs --runtime C:\build\runtime --shell C:\build\shell --out C:\build\installer --cache C:\build\cache --arch arm64
```

The application is native on each processor. The runtime is x64 in both
installers, because DuckDB publishes no `httpfs` extension for Windows on ARM
and encrypted analytics needs it; the ARM installer therefore asks for Windows
11, which runs x64 programs. `--fast` trades size for time while trying an
installer. The scripts do not sign.

| Path in `%LOCALAPPDATA%\Programs\Omnesis` | Contents                                                     |
| ----------------------------------------- | ------------------------------------------------------------ |
| `Omnesis.exe`                             | The WinUI application with its own .NET                      |
| `runtime\node.exe`                        | Node, with npm and the two manifests beside it               |
| `runtime\omnesis.exe`                     | Runs the bundled command line; Node ends when it does        |
| `runtime\omnesis-background.exe`          | Starts the library at sign-in, listed as "Omnesis library"   |
| `runtime\omnesis-worker.exe`              | The compiled private-file helper                             |
| `runtime\node_modules\@omnesis`           | The compiled packages, as folders: an installer has no links |

Omnesis is installed for one account, without an administrator, always in that
folder: Windows ignores a sign-in command longer than 260 characters.

An update closes the window with `Omnesis.exe --quit`, drains the library, ends
what still runs from the folder and sets the folder aside as a whole. A failed
or cancelled update puts it back. What was open, hidden or running in the
background before is started again. Removing Omnesis stops it the same way and
removes its start at sign-in; the library, its logs and its key stay. Windows
moves no folder that a running program works in, so the application works in the
owner's profile folder and what it opens, the installer included, inherits that.

`scripts/desktop/windows/verify-installer.mjs --installer <installer>` installs
Omnesis, opens it, installs again under the open window, from the folder the
application works in, quits and opens it again at once, and removes it, in the
account that runs it. Use a disposable one. `windows-desktop.yml` runs it for
both processors and publishes nothing.

## Resource defaults and remediation

Home setup requires current storage-growth admission from the gateway's existing
storage-pressure policy. A blocked, expired or unavailable measurement leaves
setup incomplete and points to Storage settings; a warning alone does not block
setup. Existing library reads remain available. Joined clients do not treat the
home library's storage measurement as evidence about their own collection volume.

The home app also checks the encrypted remote route independently of account
sign-in. Its tunnel, certificate and bounded public-route probe must be current;
an account link alone does not complete this prerequisite. Managed installations
refresh that probe periodically, while ordinary headless installations retain
their existing cadence. Expired or failed evidence leaves remote setup incomplete
without disabling local library reads. This check does not confirm that an
external assistant has connected or authorized tools.

The existing embedder in `packages/gateway/src/indexer/embedder.ts` runs
`node-llama-cpp` in-process and supports Apple Metal. The registry's default
selection does not itself download model weights. The desktop profile therefore
chooses a local catalog model and an explicit memory budget during creation;
the model manager performs the checked download and publishes readiness.

`recommendDesktopResources` uses catalog RAM floors and download sizes. The
recommendation is persisted once. Transient pressure must not silently change
models or vector dimensions; changing an embedder uses the existing explicit
reindex behavior. A configured cloud agent is optional and independent of
local indexing. Remote inference is enabled by the managed profile while the
existing headless default remains unchanged.

The gateway already has the needed enforcement seams:

| Seam                                           | Behavior to reuse                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `models/manager.ts`, `models/downloader.ts`    | Download progress, cancellation, startup reconciliation and concurrent capacity reservation |
| `memory-budget.ts`                             | Budget resolution, graph admission reserve and graph shedding                               |
| `storage/pressure.ts`, `storage/runtime.ts`    | Physical measurement, staleness handling, hysteresis and pausing new growth                 |
| `http/routes/storage.ts`, `storage/service.ts` | Storage status, policy, retention, trim and history-cleanup jobs                            |

Desktop remediation must use those mechanisms instead of deleting arbitrary
files or killing processes. A pressure message should name an action the user
can take and preserve existing search/read access where the backend allows it.
macOS host memory-pressure integration and full-app restart remediation need
native validation; Linux cgroup-derived evidence does not prove them.

For cloud chat, the gateway already supports API-key backend presets and a
managed Codex runtime with browser/device login. `models/agent-assignment-setup.ts`
verifies a signed-in model and assigns it atomically only if the role remains
unassigned. Desktop can expose that existing subscription flow; it does not
invent an OAuth grant for unrestricted use of the ChatGPT consumer account.
Claude Code subscriptions are unavailable in the managed desktop runtime until
its filesystem and Keychain credential namespaces can be independently verified.
The registry reports the existing backend reason, and the factory refuses forced
assignments without probing the global CLI or login. Anthropic API keys remain an
explicit alternative. The dedicated Codex home remains separate from the user's CLI home.
Managed Codex discovery runs the pinned native executable directly: the npm JavaScript
wrapper uses Node execve, which discards ownership descriptors. A short discovery
process holds both the library's data-use lease and its exclusive catalog lease.
After physical exit, the runtime validates actual vendor publication against its
pre-start digest witness, preserves every public model's instructions, context and
reasoning metadata, and removes native patch/code-mode tool selectors. No account
identity metadata enters the derived catalog. Conversation workers restart with an
immutable private static catalog; file hashes, effective controls and exact selected
model membership are checked before a thread starts. Missing, changed, unknown or
unsupported metadata refuses the turn rather than selecting a fallback model.
Installer compatibility probes use a separate scratch home and a metadata-only
client that cannot supply selectable models or create conversation threads.

The app bundles a private npm for managed runtime installation, rather than
requiring a host npm install.

## Distribution

`scripts/desktop/` assembles prebuilt native and TypeScript inputs and provides
explicit signing/notarization hooks. `prepare-runtime.mjs` builds the compiled
`omnesis` dependency closure with `scripts/runtime/stage-runtime.mjs`, installs
production dependencies in an isolated temporary tree on the target Mac,
applies production patches and copies runtime assets. Staging requires the matching
native `OmnesisRuntimeExec` product through `--runtime-exec`; it does not label an
unguarded runtime as supporting the code-use lease protocol. Bundled Node, npm
and npx launchers enter through this adapter. Runtime smoke checks copy the
verified payload into a private temporary epoch and use that same entry point,
including for native database and bridge probes. It preserves workspace
relative paths and dependencies that npm placed beside individual workspaces.
The source checkout's manifests remain source-pointing; staging performs the
existing release transformation.

The app carries a pinned Node 24 archive with a committed official SHA-256
for each supported architecture. Archives are verified before extraction.
The native launcher stages `Resources/runtime` into a private content-addressed
cache in a separate, non-purgeable Application Support directory before starting Node. Both the window bridge and login helper use that
same immutable payload path, so moving or replacing the app cannot change code
under running workers. Cache publication verifies every listed hash, rejects
extra files and escaping links, and reserves staging capacity. Release launch
authenticates the source app against the executing shell's signing team and
bundle identity. A runtime-directory environment override is available only in
debug builds. Actual managed processes retain kernel usage leases across exec;
publication and reclamation share one lock. The authenticated preload publishes
the fixed native adapter as `process.execPath`, so SDK subprocesses reserve their
own lease before loading Node even when they inherit only standard descriptors.
Managed Node launches include a fixed `--use-system-ca` policy so HTTPS trusts the
operating system's certificate store. The launcher strips inherited trust/preload
settings, including `NODE_USE_SYSTEM_CA`, `NODE_EXTRA_CA_CERTS`, `NODE_OPTIONS`
and OpenSSL certificate-path overrides. Gateway peer pins and SAS verification
still apply independently; ordinary headless Node launch policy is unchanged.
Only newly claimed empty managed installations receive a generation-bound v3
process-authority certificate. Existing uncertified incarnations are never upgraded
by observing process absence. Every runtime launch and updater/rollback candidate
requires sealed `processAuthorityProtocol: 3`; older unknown code and old cleanup
receipts remain retained. An explicit fresh generation can rotate its certificate
only after the matching completed erase receipt and new empty claim are verified.
Filesystem identities shared with Node and Rust use POSIX realpath, preserving
`/private/var` rather than Foundation's display aliases.

Owned external interpreters also retain a lease. The native `--gc-remove` operation
refuses current, in-use and legacy epochs and pending application-launch reservations.
It removes a runtime and its verified, privately owned full-app archive together,
under the publication and usage locks. A durable receipt binds both directory inodes
before deletion; interrupted cleanup blocks startup and can retry only those original
inodes. Unknown archive ownership remains a refusal.

The explicit `updateCleanupPreview` / `updateCleanup` bridge commands bind confirmation
to the current code inventory. Cleanup requires a ready protected library and a verified
completed update. It retains the active/current runtime, the previous verified app and
any restore activation epoch; the native adapter rechecks actual live consumers at deletion.
Recovery snapshots and personal backups are retained separately. The external private
`code-retention.json` ledger records at most sixteen fully verified automatic recovery
copies, including recovered update and library-restore attempts, before another journal can replace their
operation binding. A restore records the actual backup runtime epoch and version before
creating its protective copy. Absent legacy evidence remains unknown and kept.
A restore needs a free slot. An update needs no new slot and still checks pending
cleanup and the identities of previous copies before replacing a journal. Each entry binds the profile, library root, manifest and snapshot
inode. `recoveryCopies` and `recoveryCopyPin` expose only bounded metadata and explicit
pin choices; unregistered or unavailable copies are kept rather than adopted by name.
An interrupted stage has a durable ownership marker before any payload is copied.
Empty pre-marker drafts can be removed only with nonrecursive directory removal;
nonempty uncertain stages block journal replacement.

Snapshot data reclamation remains gated on the fixed native host's actual same-PID
install ownership and reacquired DATA/publication reservations. A redundant older copy
can be reclaimed while its application runs only after a newer same-epoch copy verifies;
the last copy for an older epoch additionally requires native usage-absence proof,
including separate refusal for untracked legacy incarnations. A free old code lease
alone does not prove that a legacy subprocess has stopped.
`recoveryCopyPreview` binds a separate cleanup confirmation to the reviewed copy.
`recoveryCopyRemove` and `recoveryCopyRetry` enter the fixed native host; a durable
global reservation protects the code epoch across Node's descriptor-closing execve.
The host reestablishes code and DATA usage before taking publication EX, validates
the same live install owner, and retains those reservations through physical deletion.
`recoveryCopyCancel` clears only a planned cleanup after its known native reservation
has been released. Interrupted deletion can only retry the same original inode.
The complete signed native replacement flow still requires integration and proof.
The private npm launcher enters the guarded cached Node. Recipients need no compiler, Git, Node or npm.
Native modules and executables must match the target macOS architecture.

Desktop analytics builds its pinned DuckDB engine with `httpfs`, OpenSSL and
curl linked statically. Its source and build-tool checksums live in
`scripts/desktop/analytics-build.json`; the builder runs on the target Mac
with at most two compiler workers and keeps original dependency notices.
Staging checks the exact Node binding version, replaces only its owned native
library and omits the separate extension binaries. Three isolated Node
processes must write, reopen and update one encrypted fixture across the
upstream and desktop engines. The runtime smoke check requires DuckDB to
report a built-in, statically linked encryption module and reopens an encrypted
fixture after signing. These checks must pass for the actual artifact; source
or packaging fixture tests alone do not qualify it. Source installs, npm
packages and Docker retain their ordinary pinned extension distribution.

Private runtime copies used for assembly and smoke qualification request
filesystem copy-on-write with ordinary-copy fallback. They remain separate
files: writes to a copied payload must not change its source. The same native
architecture, link and sealed-inventory checks apply to every copy. Package stage
observations report fixed names and process-relative elapsed time; they do not
replace successful qualification receipts or change operation deadlines.

`native-inventory.mjs` inventories file hashes and Mach-O architectures,
rejects escaping or dangling symlinks, and rejects non-macOS native binaries.
`assemble-app.mjs` checks the runtime's version, architecture and inventory
before creating a new app bundle. A prebuilt shell preserves its native assets,
privacy metadata and embedded background login item. Nested signing refreshes
the runtime manifest from the signed bytes before the outer app seals it;
the finished DMG receives a checksum.

The direct-download channel uses Developer ID signing, hardened runtime,
notarization and stapled tickets. Nested native code is signed individually;
Node's JIT entitlements do not apply to the whole application. The distribution
script does not publish or upload a release. Signing identity and notarization
credentials are supplied separately through the developer's local identity and
Keychain profile.
The distribution command requires Release build metadata from both the native
application and its background helper before signing or archiving anything.
Debug builds permit development runtime overrides and remain development and QA
inputs. Build the Release configuration before creating a distribution package.

Mac App Store distribution is a separate qualification boundary. The store's
sandbox and review requirements constrain arbitrary local-file providers,
subprocesses, background components and downloaded runtimes. A notarized
Developer ID application must not be represented as automatically eligible
for the Store. Store feasibility, provider capability differences and the
project license's distribution implications require explicit qualification.

Apple references:
[SMAppService](https://developer.apple.com/documentation/servicemanagement/smappservice),
[preparing an app for distribution](https://developer.apple.com/documentation/xcode/preparing-your-app-for-distribution),
[distribution outside the Mac App Store](https://help.apple.com/xcode/mac/current/en.lproj/dev033e997ca.html),
and [notarization issues](https://developer.apple.com/documentation/security/resolving-common-notarization-issues).
The [pinned runtime specification](../scripts/desktop/node-runtime.json) records the
Node version and its official release-checksum source.

## Verification matrix

Desktop permission-wire and managed SDK/authority producer changes select the
Darwin logic and application fixtures explicitly. This includes the scoped
permission schema/service and fixed native command builders; unrelated gateway
wire changes and global Linux validation inputs do not reserve desktop runners.

| Requirement                | Evidence needed                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portable installation      | Unit tests for ownership, phase interruption/resume, concurrent setup, cancellation and existing-install refusal                                                 |
| Required encryption        | Isolated real gateway/collector E2E proving encryption before first ingestion, missing/locked keys refusing startup and identity retained after crash            |
| Account/transport security | Existing enrollment attack and compatibility suites plus desktop discovery/enrollment tests; same-gateway proof for LAN failover                                 |
| Native UI simplicity       | Rendered screenshots and an independent nontechnical-user review of every ordinary workflow and recovery message                                                 |
| Native lifecycle           | Packaged macOS test of service registration/approval, login restart, crash recovery, app removal and independent headless instance survival                      |
| Sources                    | Generic descriptor-driven setup including local permissions, browser authentication, cancellation and provider-specific errors                                   |
| Search/chat everywhere     | Real isolated gateway with scripted model; joined computer can collect and independently search/chat                                                             |
| Models/resources           | Recommendation, download failure/resume, no transient model switching, pressure pause/resume and safe reclamation tests                                          |
| Package closure            | Linux fixture tests for architecture/hash/symlink checks; macOS smoke with no host Node/npm/git proving native modules, compiled workers and runtime assets load |
| Updates/removal            | Signed replacement, pre-claim resume, forward recovery after claim, legacy rollback, compatible skew, retained-data removal and explicit owned-data erase        |
| Backward compatibility     | Existing headless/Docker and older mobile/collector contract tests, additive fields and advertised compatibility ranges                                          |
| Distribution               | Exact source revision, per-architecture build, nested signature verification, notarization/ticket validation and artifact checksum                               |

The packaging unit suite deliberately uses tiny invented Mach-O headers and
prebuilt fixture trees. It proves assembly invariants, not that native modules
load or that macOS accepts the packaged app. Native build success does not
prove the onboarding or service lifecycle. Each row needs evidence at its own
scope before the application can be considered complete.

The `desktop-runtime` validation bundle includes two isolated, digest-pinned released
Linux peer cohorts: a released collector beside a current collector and current source
gateway, and a released gateway with current and released collectors. Their named
container phases check real pairing, ingestion, independent pause/resume and stable
document IDs. The reverse cohort also exercises the current production protection
reader and refuses to infer protection from a released gateway that lacks the required
capability. These source-runtime checks do not qualify a packaged app connecting to a
released gateway, a physical Mac/Linux fleet, native permissions, or the packaged macOS
runtime. Explicit execution requires Linux and Docker; unsupported execution fails
rather than skipping either cohort.

### Collector-only permission recovery

Source-permission observations distinguish access evidence from publication
protection. Optional `publicationGuard: "managed-v1"` comes from the actual
collecting engine using the guarded runner; the gateway never synthesizes it for
an older or ordinary headless collector. It is advertised only for declared
blocking requirements that the selected runner enforces; unknown, empty and
nonblocking declarations cannot authorize a trial. Configured sources also need
the blocking declaration on their actual registered instance. An inconclusive access check can offer a
local collection trial only with that fresh capability, and never after a known
denial. Rechecking before source creation must still confirm the capability.
A trial does not complete the permission prerequisite.

The version-one private bridge accepts `restartCollector` with empty parameters.
The owned daemon control socket binds the request to the current installation
instance and serializes it through the existing collector supervisor. The old
handle must exit before a replacement starts; the gateway and interactive client
transport stay intact in both home and joined modes. Generation, process authority,
retirement, restore/update admission, protected storage and saved pairing are
rechecked. A restrictive startup option prevents self-pairing throughout this
restart and subsequent retries in the same supervisor.

A successful reply is `{kind:"desktopCollectorRestart",status:"ready",deviceId,
permissionRecheckRequired:true}`. It requires a validated authenticated gateway
hello received over the new child's owned IPC channel and the same persisted
collector identity/credential after restart. Spawn, a prior connection's online
status and socket acknowledgement do not satisfy readiness. Failures expose only
bounded safe diagnostics. Cancellation drains the bridge operation but may follow
an already completed restart; native presentation must refresh the local source's
fresh permission evidence and must never translate this receipt into a grant.
