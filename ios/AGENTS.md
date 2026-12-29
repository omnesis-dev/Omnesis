# iOS — agent guide

Rules for working in `ios/`. The root `CLAUDE.md` carries repo-wide conventions; this file carries the iOS-specific contract. Read both.

## XcodeGen and project layout

The Xcode project is generated from `ios/project.yml` via XcodeGen (`brew install xcodegen`):

```bash
cd ios && xcodegen generate && open Omnesis.xcodeproj
```

Read [README.md](README.md) § "Independent device build" before changing signing or app identities. `ios/Config.xcconfig` supplies the official `OMNESIS_BUNDLE_ID` default and includes the ignored `ios/Local.xcconfig` last. Set a contributor's own base identifier and `DEVELOPMENT_TEAM` only in that local file; an authorized official-team developer may retain the default. Preserve official identifiers, existing Keychain access and the relay's explicit official-identity policy. Never assume access to another developer's Apple team, App IDs or credentials. Ask only for missing identifiers or Apple-account actions the developer must perform, then continue the implementation using ignored overrides.

**After editing `project.yml` or adding a new `*.swift` file, re-run `cd ios && xcodegen generate`** so the Xcode project picks it up. Forgetting this is the most common reason "cannot find type 'X' in scope" errors show up only at build time.

Code layout (`ios/Sources/Omnesis/`):

- `AppleHealth/` — HealthKit client + source
- `Collector/` — CollectorCore, Uploader, OfflineBuffer
- `Transport/` — GatewayClient, AdminClient, DeviceSocket, SearchClient
- `UI/` — SwiftUI views + `Theme.swift` design tokens + `PreviewMocks.swift` fixtures

## Application targets

`project.yml` declares three app targets: `Omnesis` (production iPhone app),
`OmnesisDemo` (identical code, distinct identity — see below), and
`OmnesisWatch` (the Apple Watch companion). `OmnesisWatch` is a single-target
SwiftUI watchOS app (`WKApplication`) embedded in the production app; it holds no
gateway pairing. Its Ask and note App Shortcuts relay a dictated utterance to the paired
iPhone over WatchConnectivity: **"Ask Omnesis"** relays a question, which the
phone answers via the shared `SiriAskRunner`; **"Omnesis note"** relays a note,
which the phone saves via the shared `NoteCaptureService` (attaching the phone's
location). The watch owns one WatchConnectivity session (`WatchLink`), the phone
one delegate (`WatchRelayReceiver`) that routes each message by its `kind`.
Source lives under `Sources/OmnesisWatch`, plus the dual-target-member relay
contracts `Sources/Omnesis/Intents/SiriAsk.swift` (ask),
`Sources/Omnesis/Intents/WatchNote.swift` (note) and
`Sources/Omnesis/Intents/WatchRelayDelivery.swift` (the delivery window, the
`transferUserInfo` fallback a relay is queued on when the iPhone app never
picks it up live, and the phone's handling of queued relays) and
`Sources/Omnesis/Intents/WatchVoice.swift` (a note recorded on the watch for
gateway dictation — see below).

**Capture ownership.** Offline notes and Watch recordings persist their original
`NotePairingOwner` (canonical pairing origin plus device id), independently of tokens,
credential generations and selected transport routes. Never adopt an unowned legacy capture
or send it through another pairing. Fence asynchronous delivery and destructive acknowledgements
when the client changes. `NoteCaptureContext` binds a phone draft before typing or microphone
permission waits; Ask/transcription uses that context too. The phone gate advertises `captureOwnershipVersion`; the Watch holds
captures locally until the phone can enforce owners. Legacy payloads received by a new phone move
to Unsent notes for local text copying/audio export. Keep both mixed app directions covered in the
pure contract tests and include the `capture-held` state in the Watch screenshot loop. Watch
outbox deletion requires a positive matching-ref custody ACK with `captureOwnershipVersion=1`;
transport completion and legacy replies never prove app custody. Every upgraded Watch capture
uses `WatchCaptureEnvelope` on the wire: legacy dispatch fields remain inside the protected
envelope, so even a cached capability cannot authorize a rolled-back phone to forward it. Text duplicates use persisted
`custody-v1` receipts, not in-flight claims or historical completion markers.
Old seen/Ask-start markers prevent replay but never prove custody. Retain expired or
ambiguous recordings in manual-only Unsent notes recovery; never convert an interrupted
Ask into an automatically delivered note.

**Gateway dictation for notes.** While the paired gateway
reports gateway dictation on, a Tell Omnesis capture on the iPhone is a voice
note (`VoiceNoteCaptureState`): it records (`DictationAudioRecorder`) and
shows the recording — never the phone's transcript, which it keeps out of
sight as the note's fallback text — and Done sends both to
`POST /notes/voice` (`VoiceNoteDelivery`): the note is saved at once, and the
gateway's transcript replaces the text when ready. Discarding the recording
makes it a typed note. Nobody waits for the
gateway, and the offline queue carries the recording like the note. On the
watch, Note (complication and in-app button) records instead of opening
system dictation while the gate the phone publishes in the WatchConnectivity
application context (`WatchDictationGateStore`) is on — `WatchVoiceCapture`,
which needs the watch's microphone permission — keeps the note in a durable
outbox (`WatchVoiceOutbox`, policy in `WatchOutboxPolicy`) until the
phone app confirms durable custody, handing it over again at launch, when the
iPhone becomes reachable and after failures; shows "Sent to your iPhone."; and
then ends its own process to return to the watch face once the transfer
carries the note (`WatchVoiceDismissal` — watchOS has no public
return-to-watch-face call). The phone keeps it in
`WatchVoiceInbox`, transcribes it strictly on-device for the text shown at
once, and saves it as a voice note (`WatchVoicePipeline`). Ask always uses
system dictation. Recording and transfer can only be checked on a physical
watch paired with a phone.

**Watch notes are fire-and-forget either way.** A note dictated on the
system's screen (or through the "Omnesis note" Siri intent) goes into the same
outbox as a recorded one, as its relay message (`WatchNoteWire`): it is sent
live when the iPhone is reachable and queued (`transferUserInfo`) otherwise,
and leaves the outbox only on a positive versioned app custody receipt.
Transport completion retains the local copy for retry. Fresh owned captures keep
the ordinary 7-day/50-note policy; unowned legacy captures wait for phone recovery. The phone saves a note once by its ref, which is also its gateway
note id. Questions keep their live relay.

On watchOS 26 or later, the native **Omnesis** `ControlWidget` in
`Sources/OmnesisWatchWidgets/OmnesisWatchWidgets.swift` opens the same recorder as
the complication from watch Control Center, Smart Stack or the Apple Watch Ultra
Action button. Its intent has dual target membership through
`Sources/Omnesis/Intents/WatchComplication.swift`; the action runs on the watch,
not the paired phone. Keep the watchOS 26 availability gate: the watch app and
complication still support watchOS 10.

The **Speak to Omnesis** App Shortcut opens the same recorder as the complication.
It remains the Action button fallback for older watchOS versions: a one-action
shortcut starts recording without Siri asking for a parameter.

The watch ships one **Omnesis** logo complication. Its link enters
`WatchComplicationCapture`, separate from `WatchDictation` and both Siri intents.
The recorder starts immediately without system dictation or live text, then
Ask/Tell stop and durably enqueue the recording in one tap. The phone publishes
unified-capture support and the gateway's decision-gate status in
`WatchDictationGate`. With the decision gate active, Send replaces Ask/Tell.
Legacy deep links enter the unified capture. Normal app launch shows a branded
Tap to speak button that opens the same recorder; the complication, control and
Speak to Omnesis action start listening immediately. A Siri relay or in-app dictation dismisses the capture UI.
Cancel from a complication-launched capture discards its recording and returns
to the watch face; home capture Cancel stays in the app, and follow-up Cancel
returns to the previous answer.
Tell returns to the watch face after confirmation once WatchConnectivity owns
the transfer. Automatic Send waits for a note classification before dismissal.
Audio-only capture answers are opt-in via the playback control; Siri hand-over
keeps its existing spoken reply. The answer's microphone opens
this same recorder with a single Ask action, bypassing the decision gate. The
recording carries the displayed answer's conversation id so a follow-up does
not drift to another voice thread or expire with the short Siri continuity window.
The Watch halo follows the iPhone Tell surface: two staggered expanding/fading
ripples, with smoothed microphone energy changing only the light. Reduce Motion
uses static rings; animations stop outside active recording.

`WatchCapturePipeline` handles complication audio on the phone using
`WatchVoiceInbox`. Ref-keyed state and completion receipts deduplicate transfers
across restarts. Tell with gateway dictation hands a copy into the durable note
pipeline immediately; Ask and automatic routing transcribe first, on the gateway
when enabled and strictly on-device otherwise. The local recognizer uses the
vocabulary cache and requires prior speech authorization, offered in Settings →
Apple Watch. Failures retain the original recording for retry on activation;
captures older than a week are reported and removed. Ambiguous Ask hand-offs are
reported rather than automatically replayed. Explicit Ask uses the existing
bounded answer runner. Correlated live and queued phone updates carry routing,
progress and the answer back to the Watch. The gateway advertises
`watchCapture.completionNotifications`; supported gateways accept
`notifyAfterMs: 0` to arm a completion fallback without a viewing lease.
The Watch acknowledges an actual displayed answer; the phone marks it seen
with the accepted message id so the receipt survives a racing persistence write. The
gateway gives this acknowledgement three seconds before notifying only if
the answer remains unread. Older gateways retain the short hand-off and
local notification fallback. The decision service defaults unknown
or failed classifications to Ask. The gateway's
`inference.dictation.useDecisionGateForWatch` opt-out restores two buttons.

The Watch recorder requires microphone permission. Interruptions and recording
limits stop into a ready state; only an explicit submission sends audio.
WatchConnectivity and real microphone behavior still need physical-device QA.

### Screenshotting the watch ask — the wrist's self-critique loop

The SwiftUI preview + snapshot loop below is an iOS-simulator lane; watchOS
views render only in a watch simulator, so the wrist has its own:

```bash
scripts/shot-watch-ask.sh                       # every state, 41mm + 49mm
scripts/shot-watch-ask.sh --states widest,long-question --sizes small
scripts/shot-watch-ask.sh --keep                # leave the sims booted for the next run
```

It runs `xcodegen generate` (so it mutates `Omnesis.xcodeproj` like any other
iOS lane), builds the `OmnesisWatch` target, creates a throwaway watch
simulator (Xcode ships watch device _types_ but no devices, so there is
nothing to look up on a fresh machine), and launches the app once per state
with `DEMO_WATCH_STATE` set. PNGs land in `/tmp/omnesis-watch-shots/`; `Read`
them and critique as you would an iPhone snapshot.

`WatchStateStaging` in `WatchDemoAutoPilot.swift` owns the state list and
stages each one **without starting a relay**, then writes a marker file the
script waits on. So a capture depends on neither timing nor whether a phone is
in range, an unknown state name fails loudly instead of rendering a plausible
wrong screenshot, and an empty PNG is an error rather than something you
review. Keep the script's `KNOWN_STATES` in step with `WatchStateStaging.known`.

**Always look at `small`.** The ask screen's status line is a single line that
must never wrap or truncate, and 41mm is where it breaks first. Two states
exist purely to prove the edges hold: `widest` (the longest label this build
can emit, carrying a three-digit count — it must drop the count and keep the
phrase whole, never clip) and `long-question` (a dictated question taller than
the screen — it must scroll, not be cut off).

Overrides: `OMNESIS_WATCH_SMALL` / `OMNESIS_WATCH_LARGE` (simulator device
types), `OMNESIS_WATCH_READY_TIMEOUT`, `OMNESIS_WATCH_SETTLE`.

### Recording the watch flow

`scripts/record-watch-demos.sh` drives the whole ask end to end on a pair of
simulators and records the wrist. Four things about it are easy to rediscover
the hard way:

- **Two simulators, paired.** `simctl pair` is what makes WatchConnectivity work
  between them, and it must run with both devices shut down. Pairing also wipes
  third-party apps off the watch, so it has to happen before any install.
- **Code signing must stay on.** The simulator applies the app's entitlements
  through ad-hoc signing; `CODE_SIGNING_ALLOWED=NO` silently drops them and the
  `-pairingFile` keychain write fails without an error.
- **The link needs priming.** The phone only forwards progress snapshots while
  `WCSession.isReachable`, which takes several seconds to settle the first time
  two freshly-booted simulators connect. The script runs both apps once before
  recording anything; skip that and the first clip shows a wrist stuck on
  "Working…" for the whole turn.
- **One cassette per conversation.** The replay backend is single-turn, and
  `SiriAskContinuityStore` resumes the previous conversation for five minutes —
  so consecutive scenarios would all replay as `fixture_exhausted`. The reset is
  a phone-app reinstall: deleting the preferences plist does _not_ work, because
  `cfprefsd` keeps it cached and writes it back. Uninstalling the phone app also
  removes its companion watch app, and that removal is asynchronous — reinstall
  the watch side with a retry.

Siri can't be invoked in a simulator, so `WatchDemoAutoPilot` (`#if DEBUG`,
activated by `DEMO_WATCH_ASK`) hands the question to `WatchAskRouter` exactly
where `AskOmnesisIntent` would. Everything downstream is the real path.

Because the `Omnesis` scheme now embeds a watchOS app, building it requires the
**watchOS simulator runtime** installed on the build host, not just the SDK
(`xcodebuild -downloadPlatform watchOS`) — otherwise `xcodebuild -scheme
Omnesis` fails with "watchOS <ver> must be installed in order to run the
scheme". To compile-check only the watch app without a runtime:
`xcodebuild build -target OmnesisWatch -sdk watchsimulator<ver>`.

## Quick deploy to a paired physical device

Find the UDID with `xcrun xctrace list devices`, then:

```bash
cd ios && xcodebuild -project Omnesis.xcodeproj -scheme Omnesis \
  -configuration Debug -destination 'platform=iOS,id=<UDID>' \
  -allowProvisioningUpdates build && \
xcrun devicectl device install app --device <UDID> \
  ~/Library/Developer/Xcode/DerivedData/Omnesis-*/Build/Products/Debug-iphoneos/Omnesis.app && \
xcrun devicectl device process launch --device <UDID> <your-app-bundle-id>
```

When the user is away from the macOS build host, `devicectl install` doesn't work over Tailscale (no Bonjour/mDNS). Use the TestFlight pipeline in `ios/TESTFLIGHT.md` instead.

## OmnesisDemo — the side-by-side demo app

`project.yml` defines a second application target, `OmnesisDemo`, that ships identical code to `Omnesis` but with a distinct identity:

|                       | `Omnesis` (production)                                                    | `OmnesisDemo`                                  |
| --------------------- | ------------------------------------------------------------------------- | ---------------------------------------------- |
| Bundle id             | `dev.omnesis.ios`                                                         | `dev.omnesis.ios.demo`                         |
| Display name          | Omnesis                                                                   | Omnesis Demo                                   |
| Info.plist            | `Info.plist`                                                              | `Info-Demo.plist`                              |
| Entitlements          | `Omnesis.entitlements`                                                    | `Omnesis-Demo.entitlements`                    |
| Keychain access group | `dev.omnesis.ios` plus shared `dev.omnesis.ios.notifications`             | `dev.omnesis.ios.demo`                         |
| Share Keychain group  | `dev.omnesis.ios.share`                                                   | `dev.omnesis.ios.demo.share`                   |
| APS environment       | Debug `development`, Release `production`                                 | Debug `development`, Release `production`      |
| Apple Watch app       | `OmnesisWatch` + `OmnesisWatchWidgets`                                    | `OmnesisDemoWatch` + `OmnesisDemoWatchWidgets` |
| Extensions            | Control Center control, notification service, Safari capture, Share sheet | Share sheet as Omnesis Demo                    |
| Realtime voice        | Apple audio + secure WebSocket, Lab opt-in required                       | same Apple transport and Lab opt-in            |

Both apps install side-by-side on the same device. Because the keychain access groups differ, each app keeps its own paired gateway URL + token — pair the production app to your live gateway, pair the demo app to whatever the synth/replay demo gateway is serving (`scripts/start-demo-gateway.sh`), and flip between them by tapping the home-screen icon. **No more re-pairing your live setup just to demo.** Each app embeds its own watch app, built from the `WatchApp` / `WatchWidgets` templates in `project.yml`, so the demo app's complications reach the demo app's gateway.

Build + install the demo target locally (the macOS build host, USB- or Wi-Fi-connected iPhone):

```bash
cd ios && xcodegen generate
xcodebuild -project Omnesis.xcodeproj -scheme OmnesisDemo \
  -configuration Debug -destination 'platform=iOS,id=<UDID>' \
  -allowProvisioningUpdates build
xcrun devicectl device install app --device <UDID> \
  ~/Library/Developer/Xcode/DerivedData/Omnesis-*/Build/Products/Debug-iphoneos/OmnesisDemo.app
```

`-allowProvisioningUpdates` lets Xcode request a development profile for an App ID your team owns. A custom-identity build may still need manual App ID and capability setup in the Apple Developer portal; see [README.md](README.md) § "Independent device build".

TestFlight delivery of the demo target **is** configured: it has its own App Store Connect app record, the `Omnesis Cloud Demo App Store` distribution profile, and an internal beta group. Uploads use the same archive→export→upload→compliance→notify pipeline as production but with `-scheme OmnesisDemo`, the demo `ExportOptions` (`dev.omnesis.ios.demo` → `Omnesis Cloud Demo App Store`, `….demo.share-extension` → `Omnesis Demo Share Extension App Store`, `….demo.watchkitapp` → `Omnesis Demo Watch App Store`, `….demo.watchkitapp.widgets` → `Omnesis Demo Watch Widgets App Store`), and the demo app record. The demo app record keeps its own build-number sequence; an upload sets `CURRENT_PROJECT_VERSION` and `Info-Demo.plist`'s `CFBundleVersion` to the same number so the embedded watch app matches. Release resolves `aps-environment` to `production` for the App Store distribution profile; Debug resolves it to `development`. The full demo runbook + reference IDs live in the private `CLAUDE.local.md` (kept out of this checked-in file, same as the production runbook).

To pair the demo app: start the demo gateway, then mint an iOS pairing code against THAT gateway (point the CLI at the demo config dir):

```bash
bash scripts/start-demo-gateway.sh start
OMNESIS_CONFIG_DIR=/tmp/omnesis-agent-demo cli devices pair --kind ios
```

Scan the printed QR from the Omnesis Demo app. Production app stays paired to your live gateway, untouched.

## Safari capture extension

`OmnesisSafariExtension` ships the browser extension's capture code to Safari. Its
`Resources/` directory is build output: change `extension/src/safari` (or anything
it imports), run `npm --prefix extension run build:safari`, and commit the result;
`extension/src/safari/bundle.test.ts` compares the two byte for byte. The script
reaches the gateway only through `SafariWebExtensionHandler`; the requests it may
ask for are listed twice, in `SafariBridgeRequest.swift` and
`extension/src/safari/native-contract.ts`, and both are tested against
`Tests/OmnesisTests/Fixtures/safari-bridge-requests.json`. Change all three
together. See [README.md](README.md) § "Safari capture".

The production Share extension and containing app compile
`Sources/Omnesis/Share/`, the canonical `Intents/NotePairingOwner.swift` contract
also used by the Watch, and the gateway credential shape used by widgets.
Keep the Share App Group separate from the dedicated device-only Keychain
group. See [README.md](README.md) § "Share sheet" for delivery, acknowledgement
and pairing behavior. Include `testShareSheet` in the snapshot loop.

## SwiftUI previews + visual feedback loop — mandatory

**This is the primary mechanism by which you, the agent, verify iOS UI changes without waiting for the user to look at the screen. Treat it as a hard requirement, not a nice-to-have.**

### The rules

1. **Every view in `ios/Sources/Omnesis/UI/` ships with at least one `#Preview` block.** No exceptions.

2. **Add as many `#Preview` blocks as needed to cover the view's edge cases.** A single happy-path preview is rarely enough. Think about which inputs change the layout and add a preview for each meaningful state, for example:
   - Empty state (no data, zero results, first-run)
   - Loading state (skeleton, spinner, placeholder)
   - Error state (network failure, permission denied, validation error)
   - Populated state at typical size
   - Populated state at extremes (1 item, hundreds of items, very long strings that test truncation/wrapping, very short strings)
   - State-machine variants (selected/unselected, expanded/collapsed, enabled/disabled, paid/free, online/offline)
   - Light + dark mode if the view has custom styling that isn't covered by `Theme.swift`
   - Dynamic Type extremes if the view has dense text

   If a state would lay out differently from the others, it earns its own preview. If you can't tell whether it lays out differently, add the preview — the cost is one block, the cost of missing a broken state is the user finding it for you.

3. **When you add a new view or materially change one, add or update its `#Preview` blocks in the same commit.** A PR that touches a view without touching its previews is incomplete.

4. **Mock data lives in `ios/Sources/Omnesis/UI/PreviewMocks.swift`** (gated on `#if DEBUG`). Use the existing fixtures (`PreviewMocks.sources`, `.peopleSummaries`, `.documentDetail`, `.searchResults`, `.statusSnapshot`, `.indexStats`, …) and **extend that file with new fixtures rather than scattering literals across preview blocks.** `AppStore.preview(...)` (in `App.swift`, `#if DEBUG`) builds a fully-populated store so views that require `@Environment(AppStore.self)` render without a paired gateway.

5. **Never seed fixtures from the user's corpus.** When you invent mock people, vendors, conversations, documents, or scenarios for previews/snapshots, invent them from scratch — not from anything you've seen in the user's actual emails, messages, contacts, calendar, or files. See the "Privacy — never use the user's corpus as inspiration" section in the root `CLAUDE.md` for the full rule and the invented-data conventions (`Maya Reeves`, `+1 (555) 010-0xxx`, `example.com`, etc.).

### Page layout

Settings and every page that manages one thing share one layout, built from `Sources/Omnesis/UI/GroupedPage.swift`:

- One background per page, sheets included; rows sit on raised groups, never on two tones.
- What the page is about stands on the background in a `PageHeader` (name, status, one sentence). Groups follow in the
  order the owner needs them: a problem and its fix, the main content, everyday actions, occasional ones, technical
  details behind one row, and what cannot be undone alone at the end.
- Hairlines run between rows of a group only, from the row's text to the same inset on the right, with none after the
  last row, beside a heading or around a card inside a card.
- At most one filled button. Cancel is neutral; red is for what takes something away.
- A chevron means that a page opens. A result or an error appears next to what was pressed.

### The self-critique loop (you must run this before handing off to the user)

The point of all those previews is that **you** can render them to PNGs and look at them, then iterate, without ever asking the user "does this look right?" Run the snapshot suite:

```bash
xcodebuild -project ios/Omnesis.xcodeproj -scheme Omnesis \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -only-testing:OmnesisTests/PreviewSnapshotTests test
```

PNGs land in `/tmp/omnesis-snapshots/` keyed by test name (e.g. `01-sources-populated.png`, `21-person-detail.png`). **The `Read` tool ingests PNGs.** Use it.

For every iOS UI change, the loop is:

1. Make the change.
2. Add or update `#Preview` blocks covering all relevant edge cases (see rules above).
3. Add or update the corresponding entries in `ios/Tests/OmnesisTests/PreviewSnapshotTests.swift` so the new previews render to PNGs.
4. Run the snapshot suite.
5. `Read` each PNG you touched and **critique it as if you were the user.** Things to look for: alignment, spacing, truncation, overflow, contrast, dark-mode regressions, empty-state emptiness, error-state legibility, accidental layout shifts in neighbouring views.
6. If anything looks off, fix it and go back to step 4. Iterate until _you_ are satisfied — not until you've run out of obvious things to check.
7. Only after that is the change ready to hand to the user for QA on a real device.

Telling the user "I made the change, can you tell me if it looks right?" without first running the loop is a failure mode. The previews + snapshot tool exist specifically so that doesn't happen.

When you add a new view, add a corresponding test in `ios/Tests/OmnesisTests/PreviewSnapshotTests.swift` so the visual regression net stays complete.

### Bridging the snapshot loop from a non-macOS box

If you're running on a host without Xcode (e.g. the Linux dev box), you can still run the snapshot loop on a configured macOS build host with **one command**:

```bash
export OMNESIS_EPIC_MACOS_HOST=<your-macos-ssh-alias>
scripts/ios-snapshot.sh                                  # the default PreviewSnapshotTests suite
scripts/ios-snapshot.sh OmnesisTests/PreviewSnapshotTests/testPersonDetail   # one case
scripts/ios-snapshot.sh --language de OmnesisTests/PreviewSnapshotTests/testPictureScreens   # in German
```

`scripts/ios-snapshot.sh` rsyncs your **uncommitted** `ios/` working tree to a **dedicated scratch checkout** on the host (it hard-fails if the target resolves into the primary checkout or a CI runner `_work` clone — it never touches live state), runs the suite over `ssh` with code-signing disabled (a simulator render needs none), then rsyncs the PNGs back to `/tmp/omnesis-snapshots/` on the local box so you can `Read` them. It fails loud at every step (unreachable host, rsync error, build/test failure, or zero PNGs produced) — never a silent empty success. Configure the scratch path / destination / output dir via the env vars documented at the top of the script. Then run the same `Read` + self-critique loop above on the returned PNGs.

## Fast inner loops (native lanes)

The snapshot lane above is the _visual_ gold-standard — but it builds for the simulator, which takes minutes. For a **pure-logic** change (an agent timeline/turn builder, the health normalizer/cursor, schemas, the offline buffer, markdown streaming, a sync-reminder timing) reach first for the **sim-less logic lane**, which gives sub-minute feedback before you pay for a device build:

```bash
export OMNESIS_EPIC_MACOS_HOST=<your-macos-ssh-alias>
scripts/ios-logic.sh                          # the whole logic suite
scripts/ios-logic.sh AgentTurnBuilderTests    # one XCTest class (swift test --filter)
```

`scripts/ios-logic.sh` mirrors `ios-snapshot.sh`'s bridge shape (env-host + path-guard + rsync-up) but runs **`swift test`** against `ios/Package.swift` — building + running the `OmnesisTests` SwiftPM target **natively for macOS, with no simulator, no Xcode project, and no device build**. The iOS-only UI is `#if canImport(UIKit)`-compiled-out of the `Omnesis` library on macOS, and the three UIKit-touching / live-gateway tests (`PreviewSnapshotTests`, `AppearanceTests`, `GatewayLiveE2ETests`) are `exclude`d from the SwiftPM test target in `Package.swift` so the lane stays sim-less. **Keep that exclude list in sync** — a new UIKit-touching or live-gateway test must be added to it, or the logic lane breaks.

The scratch checkout is kept **warm**: `ios-logic.sh` rsyncs into a persistent dir (default `~/omnesis-ios-logic` on the host, override with `OMNESIS_EPIC_MACOS_IOS_LOGIC_WORKTREE`) and **preserves the SwiftPM `.build` cache** across runs (it excludes `.build` from the up-sync, so the host's compiled cache survives), so a repeat run skips most recompilation. The full suite — snapshot + UI + live tests included — still runs via `xcodebuild test` on the simulator through `ios-snapshot.sh`; use the logic lane while iterating, the snapshot lane to self-critique a UI change.

## Signing in to a source from the app

`scripts/run-ios-e2e.sh` runs `OmnesisLiveUITests` after the transport suites:
the app itself, in the simulator, signing in to `Example Files` at the live
fixture's strict provider through the system's browser sheet. A provider that
ends on `http://localhost:<port>` is caught by the app's own listener
(`SignInCatcher`); the rules for what counts as a return (`SignInReturn`) run
the vectors every client shares, `wire-fixtures/sign-in-return.json`.
When that port is taken, or the person asks for another way, the app starts over
with the challenge's `otherWay`; a sign-in that then ends on the gateway brings
nothing back, and the record closes the sheet.
In the sign-in and share journeys, the simulator can stall during a TLS
handshake even after a successful request. The fixture retries timed-out
reads up to three times. Certificate failures and HTTP errors fail at once.
Mutations and app interactions are never replayed by the fixture.
Screenshots land in `/tmp/omnesis-snapshots/live-*.png`.

## Apple Health against the simulator's HealthKit

The logic lane stands `FakeHealthStore` in for HealthKit. What only HealthKit
can answer — how anchored queries restricted to a start-date window page,
resume and report deletions, and that a wake delivers recent samples first
through the real collector — is checked on the simulator by
`OmnesisHealthKitUITests`: it launches the app with `DEMO_HEALTHKIT_PROBE=1`
(`HealthKitSimulatorProbe`, DEBUG only), grants Health access through the real
system sheet, and fails with the probe's report unless every check passed. The
probe saves invented, tagged samples and judges only those. It needs an
ad-hoc-signed build so the HealthKit entitlement applies:

```bash
OMNESIS_IOS_SNAPSHOT_SIGNING=adhoc OMNESIS_IOS_SNAPSHOT_SCHEME=OmnesisHealthKitUITests \
  scripts/ios-snapshot.sh --logic --only OmnesisHealthKitUITests
```

Run it after changing `AppleHealthSource`, `AppleHealthCursor` or
`HealthSampleReading`. iOS waking a suspended app for new Health data does not
happen on the simulator; that remains a device check.

## SwiftLint, SwiftFormat, and the baseline's line-count coupling

CI pins both tools (`.github/workflows/swiftlint.yml` — an upstream release asset with a
SHA256 check, not `brew install`, whose version on a reused runner is whatever that machine
last fetched). Run those exact versions locally, or you will chase verdicts CI does not have.

`.swiftlint-baseline.json` suppresses the pre-existing violations, matching one by
**(file, rule, reason)**. `file_length`'s reason embeds the file's live line count — "currently
contains 2907" — and, unlike `type_body_length` and `function_body_length`, it counts comments.
So **adding a single comment to an already-oversized file unmatches its baseline entry**, the
violation resurfaces, and CI goes red on a change that touched nothing but a comment. About
thirty files are in that state. Regenerating the baseline needs macOS, which is the part that
hurts if you are working from Linux. See #76 for the proposed fix.

Two more traps worth knowing before you edit Swift:

- A plain `//` comment placed between a `///` doc comment and its declaration **detaches** the
  doc comment: SwiftFormat's `docComments` and SwiftLint's `orphaned_doc_comment` both fire.
  Put the note inside the doc block, or above it with a blank line.
- `swiftlint --strict --write-baseline` must be run **outside `/tmp`** on macOS. `/tmp` symlinks
  to `/private/tmp`, and a baseline written through the symlink silently matches nothing —
  it looks regenerated and suppresses nothing.

Before absorbing a regenerated baseline, compare entry counts by (file, rule) rather than by
diff size, and confirm nothing NEW became suppressed. A baseline that quietly grows is how a
red job stays hidden.

## Gateway fetch failures

Pages that fetch from the gateway route load failures through `GatewayErrorView(context:error:onRetry:)` in `ios/Sources/Omnesis/UI/GatewayErrorView.swift`. Pass the underlying `Error?` (not a pre-stringified message) and a short verb-phrase `context` ("load watches", "run the search", "start the agent"). The view classifies `URLError` / `GatewayClient.Error` shapes into shared copy, an SF-symbol icon, a Retry button, and an "Open settings" link. Inside the Settings navigation stack that link returns to the existing Settings root; elsewhere it presents `SettingsView` as a sheet.

Rules:

- **Store `Error?`, not `String?`**, on the view or coordinator. Pre-stringifying loses the type information the classifier needs to pick the right `Kind` (e.g. `URLError` → "Couldn't connect to gateway" vs. `GatewayClient.Error.unauthorized` → "Authentication failed — re-pair").
- **Don't roll your own error placeholder.** If the classifier is missing a case you need, extend `GatewayErrorView.Kind` (and `classify(_:)`) — don't branch downstream.
- **Embedded inside a `ScrollView`?** Apply `.frame(minHeight: GatewayErrorView.minScrollHeight)` so the inner content doesn't collapse.
- **Cached-data + refresh-failure surfaces** (e.g. `SourcesView`'s populated list with a stale refresh error) read `GatewayErrorView.classify(_:)` directly and render a short one-line banner instead of replacing the list with a full-screen error. Keep both surfaces driven by the same classifier so the vocabulary stays consistent.
- **`GatewayErrorView.Kind` is `Equatable`** — unit tests on the classifier live in `ios/Tests/OmnesisTests/GatewayErrorViewTests.swift`. Add cases there when extending the enum.

## Live-gateway E2E tests

`ios/Tests/OmnesisTests/GatewayLiveE2ETests.swift` runs the Swift transport clients (`GatewayClient`, `SearchClient`, `AdminClient`, `PrivacyClient`) against a real gateway process — catches the regression class no mock can: gateway response payload renames, route moves, scope tightenings. Existing `*ClientTests.swift` files mock the HTTP layer and stay; this is the complement. The other `GatewayLiveE2E<Area>Tests.swift` suites cover the owner's pages one area each and share `GatewayLiveE2ECase`: subclass it for a new area, add the class to `LIVE_SUITES` in `scripts/run-ios-e2e.sh` and the file to the excludes in `ios/Package.swift`. Put back what a test changes; every suite shares one gateway.

Run it via the wrapper:

```bash
scripts/run-ios-e2e.sh
```

The wrapper boots a synth gateway on port 17601 with the `e2e-minimal` universe, with hosted icon fetches and release checks off so third-party hosts do not decide how long a request takes, seeds sources, waits for `Jane Doe` to resolve in the people graph, writes `/tmp/omnesis-ios-e2e-config.json` (gateway URL, token and the ids of what `packages/collector/src/e2e/native-live-fixture.ts` made), then runs every suite in its `LIVE_SUITES`. The test classes read that file in `setUp`; if the file is missing it throws `XCTSkip` so plain `xcodebuild test` doesn't fail on the missing gateway.

The simulator inherits the macOS user's filesystem access, so reading host `/tmp` from inside the test works. Env vars passed via `xcodebuild test FOO=bar` don't propagate into the simulator-side test runner — that's why the file-handoff exists instead.

TLS: the test uses a `URLSession` with an "accept any cert" delegate (`LiveSessionDelegate` in the same file) since the synth gateway uses an auto-generated self-signed cert and the test bypasses pairing. Production stays on `OmnesisURLSession.shared` with its pinned trust path.

Timings: the same delegate logs a `[live-e2e]` line per request with its DNS, connect, TLS, first-byte and body phases. When a request is slow or times out, read those lines first: `unfinished` names the phase it was stuck in.

Stalls: a loaded simulator can hold every request for over a minute and then recover, so `setUp` probes `/health` before each test and retries only timeouts, for up to 240 s. A wait of a second or more logs `[live-e2e] transport ready after …`. Past the budget the test fails; it never skips.

The suite also runs the real `DeviceSocket` over the real WebSocket and TLS stack: a `LoopbackForwarder` takes the gateway away and brings it back, and path reports are scripted, because a simulator shares its host's network and `NWPathMonitor` never sees a change there. Radio transitions and iOS suspension can only be checked on a device.

`GatewayLiveE2EPhotosTests` drives PhotoKit itself: the wrapper grants the app access to Photos, and the test adds a few drawn pictures to the simulator's library, once per simulator, before it sends the library and its small copies. Deleting a photo is not driven, because iOS asks the owner first.

Not covered by this suite (intentional follow-up): pairing UI E2E (the wrapper pairs a registered owner phone through the real API).

## Remote deploy via TestFlight

When the user is away from the macOS build host and `devicectl` install isn't viable, the full TestFlight pipeline (archive → export → upload → export-compliance PATCH → tester notification) is documented in `ios/TESTFLIGHT.md` and the "Remote iOS test via TestFlight" section of root `CLAUDE.local.md`. Read those before attempting a remote test.
