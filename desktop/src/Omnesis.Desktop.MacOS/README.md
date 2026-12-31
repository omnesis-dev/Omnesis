# Omnesis for Mac (experimental)

The native macOS app presents your existing Omnesis library through the gateway's
HTTP API. The desktop runtime owns a separate configuration and data directory;
it does not adopt, restart, or alter a headless installation.

On first launch, if the app finds signs of a command-line gateway or collector
in its default location, it offers **Sign In to Find My Library** first.
The existing library must be encrypted and linked to the same Omnesis account.
**Just use Omnesis here** is selected initially in this case to avoid a second
collector on this Mac. You can still choose to collect. Creating a separate
library starts empty and keeps the command-line installation independent.

Once linked, open **Settings → General → Manage my account** to manage your hosted
Omnesis account in a browser. This opens the account page without sending
library credentials. The Web portal button opens the library itself.

When setup offers a sign-in code, use it on another device or choose **Continue
on This Mac** to open the system sign-in window. You can open the library while
this Mac connects for collection. Setup waits for the collector to pair before
showing that everything is ready, even in an empty library.

If you choose background collection, one sign-in and one approval cover library
access and background syncing. A library with an older version of Omnesis, or an
approval given in an older app, asks for the second one separately. Setup counts sources across the library.
A paired phone stays checked while offline. Expand a source warning for steps
on the affected computer and open technical details for diagnostics.

Click the menu bar mark to see where the library runs, check source status,
start a new question or open Search. Secondary-click for a standard menu.
Both Quit commands close the app. Background collection, when enabled,
continues. The sidebar shows a status only while setting up or when the
library needs attention.

Open **Assistants → Connect an Assistant** to choose a chat app or developer tool.
**Privacy Policies** is beside it. Pending approvals appear above the access levels.

Allow notifications when the library opens. When an assistant needs permission
to receive an answer or connect, Omnesis shows the request in the app and sends
a macOS alert, even when the window is in front. The alert omits the assistant,
question and answer. Click it to review the request. Requests already waiting
at startup appear in the app quietly. Access granted automatically appears in
**Audit**. Alerts work with a local or remote library while Omnesis runs,
including with only the menu bar item open. Quitting stops alerts on this Mac
even when background collection continues.

In **Assistants → Access levels**, each level lists the connections that use it.
Choose **Edit Level** to change permissions for everyone on that level. To change
one connection, open its row and choose **Move Access Level**. Select another
level or create a copy of its current permissions and edit the copy.
Choose a source account and use the filter button beside it to share only
selected items or hide them. The available choices depend on the source.
Preview matches and review unchecked records before saving the level.
Answer and Direct can use the same filters or separate ones.

With an empty library, **Sources → Pick one to start** highlights sources you
can pair with a QR code, including WhatsApp. On Macs with the Safari extension,
**Sources → Add a Source → Web Pages** offers Safari setup alongside browser
extension installation and pairing. After connecting a new source from the
catalog, **Done** returns to the page where you opened the catalog.
When a joined Mac briefly loses contact with its library, the catalog reopens
with the same search once the Mac reconnects. Choose the source again if you
were partway through its setup.

In **Sources**, **More connections** suggests missing connections. A paired phone
or browser counts even when offline. The assistant suggestion appears only when
the library accepts OAuth connections and has no current assistant.

In **Audit**, open an answer to follow the request from the caller through the
local draft and privacy check to any recorded release. Expand an agent attempt
to inspect the stored transcript. The receipt shows the answer the caller
actually received. A held draft or an approval alone does not establish receipt.

The supported full-feature distribution is a Developer ID signed, notarized app
inside a DMG. Mac App Store distribution additionally requires App Sandbox and a
separate audit of every provider and embedded executable. This project does not
claim Mac App Store eligibility.

CI's unsigned app artifact contains separate Release and Debug build inputs;
neither runs a managed library until the complete app has been signed. Its bundled
[unsigned-build note](UNSIGNED-BUILD.md) explains development QA and the distinction
from a release installer. Use the genuine Debug input for development-signed
in-place update QA; a development signature does not satisfy the Release
updater's distribution assessment.

The native visual system uses adaptive blue-grey surfaces and a blue
accent. Appearance follows macOS by default; Settings → General offers System,
Light and Dark, with changes applied to open windows. The existing brand vector
uses light ink in dark appearance and dark ink in light appearance, without an
app-icon tile inside the window. Semantic colors, typography and component usage
are documented in [the desktop design system](../../../docs/desktop-design-system.md).
The app does not require transparency effects.
Modal content uses the same opaque canvas through a shared native sheet wrapper;
the system continues to manage titlebar and toolbar materials.
Automatic startup is a required setup step, with a separate pending-approval
state. A verified owned installation attempts registration once, recording that
attempt before contacting macOS; later revocation requires explicit repair.
Source, computer and startup status refresh while the app remains open and after
it returns to the foreground. These monitors belong to the store, so they also
run with every main window closed or during a menu-only launch. A role, API or
installation change cancels and joins the old checks before their replacements
start; a view cannot stop prerequisite monitoring by disappearing.
If the first source list or sync status request fails, Setup keeps checking while
Omnesis retries. A second failure shows a connection warning with a link to
Sources. Confirmed permission and sign-in problems appear immediately.
Failed refreshes leave setup unverified without
disabling existing library reads or treating a network failure as an OS denial.
If the background owner becomes unavailable after a library was verified, the
app preserves reads for that same installation and connection while showing
required repair. A different installation cannot inherit that read connection,
and a portable ready response cannot clear a native ownership block.
When the background service first reports this installation’s app or collector ID,
the open page and drafts stay in place. A replacement ID still resets the window.
Library HTTP panels and their drafts belong to one immutable API context. Changing
that context clears cached metadata, unsaved credentials, approvals and document
selection. Retired requests are canceled and joined before successor dispatch;
a late phone code is withdrawn only through the library that issued it. A return
to the same API object creates a new context. Background-helper loss within an
already verified installation preserves the existing HTTP connection and its
approved scopes; it does not grant a new connection or native lifecycle authority.
Home setup also requires fresh storage admission and an observed remote-library
connection. Optional malformed or legacy evidence leaves these prerequisites
unverified while preserving protected local reads. A generation-bound native
timer expires the evidence using wall and monotonic clocks even if status polling
stalls; an unchanged response cannot renew its deadline. The connection repair
sheet uses the existing account status and reconnect operations, and only a
fresh coordinator projection can complete the prerequisite afterward.
A recovered app can expose an authorized recovered library before installation
is finished. Its startup row remains pending until authenticated native evidence
matches the installed app and current installation; an enabled login item alone
cannot complete this step.
The helper tracks the installed application object separately from the runtime's
immutable code epoch. Retained rollback helpers accept an origin only through the
authenticated native handoff and cannot start collection while origin is unknown.
Running a retained version while a newer app remains installed leaves an explicit
installation prerequisite; login-item enabled status alone does not clear it.
Actual signed handoff, Finder move/replacement/Trash and next-login behavior need
packaged qualification; pure metadata and owned-process tests do not prove them.
When a source loses its sign-in, choose **Sign In Again** in **Sources** to
reconnect the existing account on the device that reported the problem.

A provider sign-in opens in the default browser. When another computer collects the source and the provider returns to
`http://localhost`, the app listens on that address, on loopback only, passes the answer on to that computer through the
library and comes forward. It listens from the moment the page opens until the
sign-in ends, is cancelled or has waited 15 minutes. If another program holds the
address, the app leaves the sign-in to it. **It did not come back?** lists
the other ways to finish: another address the provider can return to, or pasting the
address of the browser’s last page.
`scripts/desktop/sign-in-live.mjs` proves this with the real browsers of a Mac:

```sh
OMNESIS_EPIC_MACOS_HOST=<your-macos-ssh-alias> node scripts/desktop/sign-in-live.mjs \
  <command that runs DesktopSignInLiveTests on that Mac>
```

During startup, Setup retries unavailable checks for up to 15 seconds before
showing a warning. Confirmed denials appear immediately. Sources needing Full
Disk Access share a settings button while each source is checked separately.
If an access check fails, **Setup → Give Access** still offers the settings
declared by the local source. Return to Omnesis to recheck access.
After a denied check becomes readable, the access page requests a sync once
and offers **Retry Sync** if the request fails. A readable check only confirms
access. The **Sources** page reports collection progress.

The source access coach asks only for descriptor-declared scopes. Opening System
Settings or restarting collection never grants access, and a readable source root
does not clear a retained error for an unreadable descendant.
An unverified-access trial additionally requires the selected local collector's
explicit managed publication-guard capability; a local device ID alone does not
establish it. Missing or unknown capability requires updating and rechecking.
Source forms load the selected collector's complete descriptor, rather than using
another computer's metadata from the fleet list. Missing permission declarations
remain unverified. An older gateway can forward explicit no-local-permission
metadata from a newer collector, but adding a source whose access still needs
verification requires compatible permission-check support on both ends. Existing
library reads and collection are not blocked by this onboarding limitation.
Host setup additionally requires disabling automatic system sleep while
connected to power. A bounded read of the system's AC sleep policy and current
power source verifies this condition; display sleep and screen locking remain
independent. Public power-source notifications invalidate stale readiness after
unplugging, and foreground/periodic checks detect policy changes. Unknown output
or unsupported UPS policy cannot complete setup. The reusable guide distinguishes
desktop and laptop settings and links to Apple's steps. Opening it changes no
settings and supplies no readiness evidence. Disabling idle sleep does not
override manual sleep, closing a laptop, shutdown or network loss.
Navigation and toolbar structure follow Apple's
[SwiftUI app design guidance](https://developer.apple.com/videos/play/wwdc2025/323/),
with semantic control hierarchy informed by the
[button guidelines](https://developer.apple.com/design/human-interface-guidelines/buttons).

A Mac joined to an existing library can find that same gateway on its local
network, including a gateway installed from source on Linux. The background
helper owns one Bonjour browser while the signed installation is active; closing
the main window or quitting presentation does not transfer browser ownership.
Local Network access is explained in Settings. A denied or unavailable nearby
route does not invalidate an authenticated working remote connection. Opening
System Settings does not prove access; Check again obtains a new bounded native
observation. Unrelated advertisements cannot select a library or grant access.

If the joined Mac's saved library access is revoked, Sign In Again renews that
interactive grant through the existing account and owner approval flow. Its
device key and selected library stay bound, and the collector's separate key,
grant, sources and sync positions are kept. Automatic reconnect remains
noninteractive; an offline route or a certificate refusal keeps its own recovery
flow.

## Build and test

Use Node 24 for the portable runtime and Xcode 26 plus XcodeGen for the app.
Generate the Xcode project with `cd desktop/src/Omnesis.Desktop.MacOS && xcodegen generate`, then build the
`OmnesisDesktop` scheme. Pure lifecycle/bridge models are a separate SwiftPM
library. Its process tests use the same pinned standalone Node distribution as
the app, prepared before tests run:

```sh
node scripts/desktop/prepare-node-test-fixture.mjs --arch "$(node -p process.arch)" --out desktop/src/Omnesis.Desktop.MacOS/.node-fixture
node scripts/desktop/prepare-codex-keychain-test-fixture.mjs --arch "$(node -p process.arch)" --out desktop/src/Omnesis.Desktop.MacOS/.codex-keychain-fixture
node scripts/desktop/codex-backend-test-fixture.mjs --out desktop/src/Omnesis.Desktop.MacOS/.codex-backend-fixture
swift test --package-path desktop/src/Omnesis.Desktop.MacOS
```

UI tests use the generated Xcode project and a macOS destination. Admit builds
and tests through the host's configured native test queue when one is installed.
The native check bridge and GitHub workflow prepare the fixture automatically;
tests perform no downloads and never substitute a globally installed Node or Codex.
For a focused bridge run, pass `--filter SuiteName/testName` to
`scripts/macos-logic.sh`. This narrows execution; it does not replace the complete
Core lane.
For one hosted class or case, use `scripts/macos-test.sh --hosted-only --filter DesktopSourceSetupTests`
or append `/testName` to the class name. The target stays
`OmnesisDesktopTests`; filtered success covers only that subset, not the full
hosted, Core or external UI gate. A filtered run also requires a valid xcresult
summary with at least one passing test and no failures; an empty or entirely
skipped selection fails. Its bounded summary and subset receipt stay in the
private evidence directory. Hosted tests open windows on the test Mac:
notify anyone using it before admitting a run, including a filtered run.
Hosted GUI integration tests mount the production SwiftUI root and press its own
accessibility controls against a scripted loopback HTTP/SSE service. This exercises
sending, streaming, completion and cancellation without model inference; it is
distinct from the external XCUITest runner and from packaged first-run qualification.
The scheme and admitted test bridge disable parallel testing: these cases share
application windows and process-local test adapters. Keychain component fixtures
restore their process-local interaction setting and remove only their own items.
CI retains application-test evidence after a completed Core-test failure. The
actual Core outcome still fails the job and blocks unsigned package assembly.
The `DesktopGallery*Tests` classes, which photograph every window, run in a job of
their own on Apple silicon. Its pictures are kept for a week as
`macos-desktop-gallery-arm64`.

The reusable desktop workflow also runs a separate Intel external-accessibility
diagnostic. Its comparison method queries a test-only AppKit control app,
then the owned Omnesis Debug app in the same runner method. The diagnostic
requires explicit runner-only opt-in and exactly one passing result with no
failures or skips. Its bounded phase and result receipts do not qualify the five
ordinary product UI tests or identify the cause of an accessibility failure.
The control app belongs only to the scheme's testing action; it is not a product
dependency or part of ordinary run, profile, analyze or archive actions.

After the comparison, a separately opted-in method audits the same fixture with
native minimize, resize and full-screen window chrome. It requires its own single
passing result without failures or skips and retains a distinct result bundle.
This diagnostic does not replace the product Welcome accessibility audit or
verify VoiceOver interaction. The fixture's default window style is unchanged.

Core tests keep a partial lifecycle receipt after the background-observer suite
prepares an XCTest listener. It records only delivered callbacks; the latest
record does not identify one exclusively active test or prove suite completion.
CI attempts an early upload even when Core fails, but a hard runner/job deadline
can prevent artifact retrieval.

Native builds also retain a bounded, redacted projection of generated test-plist
structure. It excludes environment and argument values and is diagnostic metadata,
not executable test configuration, process ownership or accessibility readiness.

Window captures use ScreenCaptureKit's current-process-only API, without requesting
Screen Recording access or capturing another application's windows.
The Codex fixture is the integrity-checked pinned distribution. Its Keychain test
runs once in the hosted GUI integration target, matching the app's Aqua security
context; pure SwiftPM tests do not mutate the user Keychain. The hosted test
uses an invalid fixture value in a new, isolated account, verifies that no
credential file appears, and deletes only that account. It performs no real
sign-in or model request; a locked or unavailable Keychain fails the test. The test
also compares vendor status, the explicit User-domain metadata query and the
security tool's selector. A successful save alone does not qualify removal or
absence checks when those views disagree.

The scheme also builds `OmnesisRuntimeExec`, which must be supplied when staging
the matching runtime. After the native build, assemble a complete development app
on the target Mac with:

```sh
node scripts/desktop/prepare-runtime.mjs --out /tmp/omnesis-runtime --cache /tmp/omnesis-runtime-build-cache --runtime-exec desktop/src/Omnesis.Desktop.MacOS/build/Build/Products/Debug/OmnesisRuntimeExec
node scripts/desktop/smoke-runtime.mjs --runtime /tmp/omnesis-runtime
node scripts/desktop/assemble-app.mjs --runtime /tmp/omnesis-runtime --shell-app desktop/src/Omnesis.Desktop.MacOS/build/Build/Products/Debug/Omnesis.app --out /tmp/Omnesis.app --arch "$(node -p process.arch)" --version "$(node -p 'JSON.parse(require("fs").readFileSync("packages/core/package.json")).version')"
```

### Journeys

`Journeys/` holds XCUITests that use the assembled application the way its owner
does, from a Mac that never ran Omnesis: the window, the helper, the library and
the collector are the real ones. The `journeys` job of `macos-desktop.yml` plays
them on Apple silicon and keeps the pictures and logs for a week as
`macos-desktop-journeys`. Look at the pictures after a change to a screen.

`scripts/desktop/macos-journeys.mts` starts them and plays what is around the
Mac: the relay, a certificate authority, the owner's browser with its passkey,
and a second computer with a library and a scripted assistant. It empties what
Omnesis keeps on the Mac before each journey, so it only runs on a hosted runner.

A hosted runner has no Apple developer certificate, and the application, its
helper and its runtime check each other's. The job therefore builds a copy that
links `Journeys/TestAuthority.c`, which accepts a certificate the runner trusts in
place of Apple's, and `scripts/desktop/prepare-macos-journeys.mjs` signs it with
one. Every other check is the ordinary one. What only Apple's signature or
notarization decides is not proved here.

To compile the native application and both hosted and external UI test bundles
without running them, use `scripts/macos-test.sh --build-only --compile-tests`
through the configured native build pool. This mode performs Debug
`build-for-testing` with the usual ad-hoc test signing, retains the generated
configuration schema and a compilation-only receipt, and stops before test launch.
It does not prepare or build analytics, assemble a package, or qualify GUI behavior.
It is separate from the default Release build-only scope and cannot be combined
with package or hosted-test selectors.

The native build bridge also accepts `scripts/macos-test.sh --build-only --package`
when the configured native pool admits the build. This explicit scope installs
locked build dependencies under an isolated home, compiles the production closure,
assembles an unsigned Release app, and runs the actual bundled-runtime smoke check
before and after assembly. It also compiles the standalone QA services against
that runtime, exercises real loopback TLS, scripted model HTTP and local ACME,
and retrieves their portable raw tree with the qualification record. The tree
lives under `evidence/<attempt>/services`; its Node and native dependencies are
copied into it, so relocation does not require the build checkout. A success
record requires the services child to exit after normal shutdown. A forced stop
retains failure metadata and leaves normal service closure unverified.

The assembled app remains an ephemeral build input; the distribution workflow
owns archived applications. This check does not sign, notarize, publish, exercise
a personal account, or qualify app/helper startup and OS permissions. The default
build-only scope remains the native Release build and static analytics library
build.

The complete app bundles the compiled runtime under
`Omnesis.app/Contents/Resources/runtime/`: `node` and
`packages/cli/dist/index.js` plus its package closure. A development build can
point at that same staged layout with `OMNESIS_DESKTOP_RUNTIME_DIR` in Debug
builds only. Before launch, the native shell verifies and copies the full payload
into a separate, non-purgeable Application Support cache, keyed by the runtime manifest's hash. Both the app and
login helper run from that stable path even if Finder moves or replaces the app.
While the release app is open in the background, it normally checks for updates
once a day. A notice at the bottom right opens Settings → Updates. Dismissing
it silences that version. Automatic installation is a separate opt-in.

Release builds require the source app's valid signature to match the executing
shell's signing team and the desktop bundle identity. An update is one action:
a release is downloaded, verified, staged and put in place of the
running app, which reopens as the new version and finishes once its library is
ready and encrypted (Finder opens the release instead when the app's folder is not
writable). An app replaced by hand holds the library until its first launch, when
Omnesis verifies the replacement and switches automatically. If that step stops,
choose **Try Again**. A failed mount with no attached image does not block
another attempt. If an installer volume is busy, Omnesis can still quit and
tries to close its own volume again during the next update.
Desktop upgrades keep data in place without taking a backup. Make a personal
backup first if needed. The previous app can resume until the new runtime claims
the library. After that, the new runtime must finish opening it. Older updates
with verified recovery copies still support explicit rollback.

If Omnesis cannot verify its background service after a manual replacement,
an earlier helper may still be running. Save your work, log out of macOS,
then sign back in and open Omnesis.

Updates offers an explicit preview and confirmation to remove older application code. Cleanup keeps the
current and active versions, pending recovery/update versions, uncertain launch
reservations and one previous verified application. Kernel-held usage leases
prevent removing code still in use. Personal data and recovery snapshots are
retained separately. The portable runtime tracks at most sixteen verified automatic
recovery copies from earlier application updates and library restores. It
preserves pin choices and checks capacity before another restore. Explicit snapshot reclamation requires a separate native reservation;
application-code cleanup never deletes a personal backup.
The app
refuses to launch an incomplete bundle; it never substitutes a globally installed
CLI or another checkout.

Distribution inputs must come from the scheme's Release configuration, including
its background helper and `OmnesisRuntimeExec`. Use the Release product paths when
staging and assembling that app. The distribution script rejects Debug or
unstamped app/helper builds before signing or making a DMG; the Debug example
above is for isolated development QA.

When ChatGPT sign-in is available and answers are unset, Setup and Settings → AI
offer **Sign In with ChatGPT**. **Other Options** leads to API keys, with
**Local inference** under **More AI services**. Signing in chooses an available
answer model only when no other model is assigned. To replace your current
model, choose **Use for Answers** and confirm the switch. The ChatGPT page
shows which model answers and tells you when your plan has no available
answer model.

In Settings → AI, open a role to switch back to a recently used model or
choose an AI service and browse its models. Longer lists have a search field.
Choosing a service only filters the list. Choosing a remote model still asks
for confirmation.

When this Mac hosts the library, Omnesis automatically uses Apple Vision to read
text in images and scans. It needs no download or developer tools. If Vision is
unavailable, Omnesis checks for an installed copy of Tesseract. Choosing another
model or turning image reading off overrides automatic setup.

Settings → Privacy shows the installation reporting preference for the library
and a read-only summary of which tasks may share data with each external AI service.
Change model assignments in Settings → AI and privacy policies in Assistants.
A green shield beside the model in Ask indicates confidential inference.
A Mac that displays the first notice waits for a choice before recording
acknowledgement. Opening Setup does not by itself activate reporting. A choice
on another device applies to the same library.

In Assistants, **Approve from the agent's app** chooses whether an assistant can
ask for an approval with a card in a chat app, with a question in the terminal,
both or neither, and whether it shows the answer or a link to Omnesis. A held
answer lists the sources that would be shared with it. When Watches are
available, granting access to them still requires unrestricted answer sources.
A filtered account shows how many records are shared and how many are hidden.
Use **Who Can Read This?** in the document inspector to check answers and
direct access separately.

Sources shows collection progress by device. In a conversation, follow a reply
to its original message or use the links between parts when available.

Managed ChatGPT sign-in uses a dedicated canonical Codex home and strict macOS
Keychain credential storage. Concurrent workers share that credential namespace
while keeping separate workspaces and state directories. A legacy plaintext
credential file blocks use until explicit sign-out; logout and removal verify
absence of only this installation's Keychain account. Diagnostic vendor state
still requires its own persistence audit; ephemeral threads alone do not prove
all diagnostic files are encrypted.

The app starts `desktop bridge` over a private JSON-lines pipe. Lifecycle replies
and interaction prompts determine the real onboarding state. Gateway tokens stay
in memory, never in URLs or Preferences. A home library only becomes available
when the runtime confirms encrypted storage. Local certificates are pinned via
the shared Apple transport client. For owner edits on a joined Mac, the app
uses the paired gateway’s pinned HTTPS origin and keeps the owner session in
memory. The local proxy accepts only the paired bearer credential and never
receives the owner cookie. Owner edits refuse redirects.

The embedded `OmnesisBackground.app` observes the application's lifecycle and runs
`desktop daemon`. Opening the app starts this observer independently of login
preferences. Required login startup is registered through `SMAppService` once
the app confirms its owned installation. Pending approval or a disabled service
leaves setup incomplete and offers explicit repair in System Settings. It does
not request root access. The observer keeps running after a
daemon exits, preserves ordinary Finder moves, and requests keep-data retirement
when its application is trashed or deleted. Pending update/restore recovery intent
is preserved. Packaged Finder and login behavior still need native qualification.
If the app returns from Trash after the helper has frozen starts, that helper
finishes its joined shutdown instead of reopening its old preparation gate.
Open the restored app and choose Retry if its background connection needs to
restart; a fresh helper respects any durable retirement or recovery intent.
Stopping Omnesis preserves the library. Removing data is a separate explicit operation.
Quitting joins the presentation's control connection and prerequisite monitors;
background collection continues independently. Unconfirmed connection cleanup
keeps the app open with an error while preserving verified library reads.

Native sources use provider descriptors and the existing discovery, validation,
credentials, authorization and add endpoints. Chat shares the Apple `AgentClient`
for HTTP/SSE and conversation persistence. Source setup renders provider credential
instructions and typed sign-in forms. Per-account keys remain available for retry
until the connection succeeds. Hosted provider widgets use a separate ephemeral
browser view pinned to the library’s public certificate, with outgoing cookies
blocked. The browser receives no library administration credential; bounded
widget results return through the native authenticated API. One App Shortcut, Ask Omnesis, reaches
Spotlight and Siri: it opens the window on a new conversation and sends the question,
holding it until the library is open and a model can answer. Personal library contents
are not indexed into system Spotlight.

The first-launch screen separates an existing-account discovery from the explicit
choice to create a first library. Joining an existing library asks for one home
choice; interactive access and background collection keep separate approvals but
stay bound to that home. An offline home is not replaced by an online sibling.
A failed discovery never offers an empty
account as though it were confirmed. Creating a first library requires the
person to confirm this is their first and choose the Mac that will stay awake.
The account form supports existing/new accounts, invitation codes and the
configured certificate authority's terms. Download progress uses the runtime's
measured byte counts; a failed model download offers an explicit retry.

In **Devices → Connect a Device → Computer**, follow the instructions to sign in
on the other Mac. Only choose **Connect Without the App** for a command-line
installation. Viewing the Mac instructions never creates a pairing code.
Setup counts library sources across all devices. A phone
needing reconnection stays visible even when another phone is online.

Phone pairing and assistant connections use the ready Omnesis relay address
advertised and authorized by the gateway. They never fall back to a LAN address.
The gateway builds the phone QR with its certificate or key pin, so the relay
can be used even when manual entry is unavailable. Closing the sheet withdraws the
unused code. The sheet lists currently connected phones without attributing them
to that code; finish and confirm the connection in the phone app. Assistant approval starts from the connecting app's comparison code
and requires an explicit source selection. Direct source reading and answers
without privacy review have separate, visible choices. A required passkey
confirmation uses the library's secure browser page; the app never bypasses it.

The native process clears inherited headless configuration, Node loader/trust
settings and inference API keys before launching Node. Its runtime environment
keeps the real user home for Keychain and prefixes the cached runtime directory.

Choose **Settings → General → Maintenance → Reset this Mac → Reset…** to
change how you use the app. Reset erases the app’s local data, encryption key
and saved connections. Original source files and separate command-line
installations stay intact. A remote library stays on its host.

**If this Mac hosts your library, reset permanently erases the library and its
built-in backups.** Other devices lose access. Save a backup and your recovery
file and code elsewhere before choosing **Erase Library and Reset**.

After reset, choose **Set Up Omnesis Again**. To connect to another computer’s
library, choose **Sign In to Omnesis** and select **Also collect from this Mac**
or **Just use Omnesis here**. To start a new, empty library, choose **Create My
First Library → This Mac**. If this Mac also has a command-line installation,
the choices are **Sign In to Find My Library** and **Create a Separate Library**.

To remove the managed installation, choose **Settings → General → Remove Omnesis
from this Mac**. Keeping the local data and encryption key is the default. Erasing
local Omnesis data requires a separate confirmation. The app asks the runtime for
an ownership-bound removal preview, unregisters its own login item, and displays
the actual outcome. An unfinished saved-key cleanup remains visible and can be
retried. After successful removal, a separate confirmation can move this verified app
copy to Trash and quit. Pending key cleanup never enables that action. You can
also keep the app and quit manually. Tests never invoke actual Trash operations.
The app never removes your original source files or another installation.

**Settings → General → Recovery protection** prepares recovery only on the Mac
that owns the library. Save the sealed recovery file and its code separately,
then explicitly confirm. Drafts expire after five minutes; cancellation leaves
existing recovery protection intact. Replacement requires its own consent and
never changes the library's encryption key. Keep older recovery codes for older
backups. Recovery protection does not make a backup of the library.

The Storage settings page refreshes the gateway's actual measurement, changes
its library size limit, and starts or cancels older-history cleanup. Cleanup
requires confirmation and always preserves the newest backup. Unknown
measurements stay unknown; cancelled or partially failed cleanup reports what
was already removed. Selecting a source history limit previews monthly and cumulative storage
and estimates how much Omnesis would keep or remove. The cutoff month and
unreliable dates appear separately. Protected items stay, and freed space may
be reused inside the library. Changing the selection only updates the preview.
Review the change and confirm separately to apply the rolling limit.
Memory settings show the measured library process and save startup budgets.
Applying them requires an explicit restart on the Mac that owns the library.

Backups settings creates actual backups or JSON/CSV exports, follows generation
status, and downloads completed artifacts through authenticated streaming. Save
creates a new private file and refuses existing destinations and redirects.
Cancellation removes only the download's own partial file. Readable or mixed
contents require explicit consent; encrypted data payloads still leave archive
metadata readable. A download is reported saved only after complete TAR framing
(including the terminating blocks), successful completion and synchronization to
disk. A clean HTTP EOF without Content-Length cannot certify a truncated archive.

Recovery protection also accepts an existing recovery JSON file and its code.
The managed home must retain both modern encryption markers matching that key.
Import refuses another existing Keychain key, uses atomic create without update,
and verifies both required-encryption Keychain mirrors before reporting recovery.
A locked Keychain, foreign file or incomplete marker restoration stays a visible
failure. File contents and the entered code remain in memory and the private
runtime pipe; importing never creates a replacement root key.

**Settings → Backups → Move a library to another Mac** explains how to
transfer a backup to a new, empty library. Save the recovery file and code
before making the encrypted backup. Stop the original installation after
saving a copy. Keep it stopped and retain it until you have checked the data
on the destination. Reconnect clients to the new library and review sources
before resuming them. This procedure does not transfer the old server identity.

General backup restore uses the selected original archive through a private file
selection descriptor. The sidecar copies it directly into encrypted staging,
authenticates the archive and recovered source keys, and issues a short-lived
one-use preview confirmation. Applying it stops only the owned runtime, reserves
all store owners, retains a protected recovery snapshot, and rebuilds trusted
stores while retaining this Mac's account, credentials for its own identity,
certificates, model connections and root key. Source credentials and user-authored
prose are rewrapped for that root. Restored sources, watches and automation stay
paused for review. Model connections remain, while every model role and automatic
personal-data deletion policy pauses until review. New backups include chat
history with inert imported sessions; older backups without the history marker
preserve existing chats. Derived summaries rebuild. No restored data or source root key is written as plaintext
staging. Legacy SQLite and analytics inputs have bounded memory-only handling.

An applied backup remains pending until a separate explicit Start verifies real
protected health, the retained administrative identity, database integrity/schema
and measured data counts, and the paused review state. Automatic startup cannot
mint that operation-bound activation. Failed verification remains fenced, with
an explicit recovery action for the previous library. Unknown schema versions
and nonempty database sidecars are refused rather than silently losing data.
The original archive remains untouched; a readable original stays readable.

Erase and restore publication run in a fixed operation subprocess under the
native exclusive data lease. Runtime consumers and descendants retain shared
data leases; control bridges do not. The controller holds the restore-session
lease until its exact operation host exits, while that host revalidates the
durable operation and owns all install and store leases during mutation.
After confirmed data erasure and authoritative Keychain absence, creating a
fresh installation is a separate confirmed action. It preserves the erase
receipt, publishes a new identity generation last, and requires a new bridge
before setup. Retained-library reinstall keeps its existing identity.

Settings → Backups also reads the private bridge's automatic recovery-copy catalog
and saves per-copy keep choices through `recoveryCopies` / `recoveryCopyPin`.
It shows retention registration time, preserved interrupted copies and unknown
older copies separately. Clearing a keep preference never deletes a copy. The portable
bridge provides a separate verified preview, explicit cleanup, exact-operation retry
and planned-cleanup cancellation. Its native host retains install, data and code
publication ownership through deletion; unknown legacy consumers cannot authorize
cleanup. Personal backup/export downloads remain separate from these local automatic
recovery copies.
The native confirmation names the selected copy and the authoritative copy that
will stay kept, shows its recorded size, and requires a separate acknowledgement.
Stopping waits for the runtime to drain, then reads the current catalog. An
unfinished removal offers only the original operation's retry; a planned removal
can be cancelled while keeping its copy. Unidentified replies never enable removal.

When you open **Full Disk Access** from a configured local source, macOS may
quit and reopen the app. The next launch within ten minutes checks that source
again. If the same Mac still reports access denied or unavailable after startup,
Omnesis restarts its collector once and checks again. The visit is forgotten
on an ordinary return or at the next launch. Preferences retain only a timestamp
and a digest identifying the visit’s scope.

Permission recovery can use the portable `restartCollector` command, independently
of the whole-library restart for startup settings. Both hosted and joined Macs
restart only the exact supervised local collector, wait for its exit, then verify
the replacement's authenticated device identity against the unchanged saved
credential. This path cannot self-pair or enroll a new identity. It does not
restart the foreground app, background helper, gateway or another installation.
Its `permissionRecheckRequired` reply requires a fresh source capability probe;
collector readiness is not permission authorization. Cancellation can arrive
after collection has restarted, so the UI refreshes evidence instead of reporting
an assumed outcome. Pending lifecycle operations and uncertain ownership refuse
the action.

### Search and document previews

In Search, open **Sources** to filter the list and choose several sources.
Click a selected chip to remove it or **Clear All** to remove every selection.

Search results, recent items, the reader, attachment tiles and the Connections panel
show available document previews. The app shares preview requests within the current
library session and keeps the images in memory. Select an attachment to read its
document in Omnesis. Open Original opens the source when available.
