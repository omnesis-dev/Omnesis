# Mobile UI journeys

`scripts/run-mobile-journeys.sh` opens the iOS or Android app and drives its
main journeys the way a person does — launch, tap, type, read what appears —
against a real gateway serving invented data. The unit, snapshot and Roborazzi
suites check pieces of each app in isolation, and the live-gateway transport
tests check that the apps decode real responses; the journeys are the one place
where a tap on a real screen has to reach the gateway and come back as
something on screen.

## What they cover

| Journey                 | What the test does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pairing                 | Starts unpaired, taps _Pair with your gateway_, gets past the camera (no camera on a simulator; the Android test declines the permission), pastes the QR payload the gateway minted, checks the confirmation names the gateway, confirms. It passes when phone setup shows _Connection verified_ and the gateway lists the new device, then skips setup and lands on the Ask screen.                                                                                                                                                                                                                |
| Search                  | Opens the menu, picks Search, types `Acme Q3 Planning` and waits for that document in the results. On iOS a second run cancels the first tap on the Search row and passes only if the journey notices and taps it again.                                                                                                                                                                                                                                                                                                                                                                            |
| Open a document         | The search above, then a tap on the result; passes when the document's text (`Draft the migration plan by Friday`) is on screen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Ask the agent           | Deletes the gateway's conversations so the app opens on an empty Ask screen, types `Where was I on September 2?` as soon as the composer takes the keyboard, while the app may still be opening its session, and sends it; passes when the answer names `Studio Northstar` (on iOS, also when the conversation shows exactly that question). On iOS a second run cancels the first tap on Send, the way the system can take a touch away, and passes only if the journey notices and sends again.                                                                                                   |
| Phone sources (iOS)     | Menu, Sources, Add a source, then _Sources this phone collects_; passes when the page that turns them on opens, closes and opens again.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Remove a source         | Menu, Sources, a source another device hosts, _Remove whole source_, confirm. It passes when the page says the source was removed, the gateway no longer lists it, and back in the list its row is gone, then the row that says its data is being deleted.                                                                                                                                                                                                                                                                                                                                          |
| Folder filtering (iOS)  | Uses real swipes to load a second folder page, selects a folder, reopens at the retained visible region, types another query and checks its first result, then saves and verifies the exact selected reference through the paired owner API.                                                                                                                                                                                                                                                                                                                                                        |
| Lose the network        | Opens Settings and takes the network away, then brings it back. Android toggles airplane mode, so the system's network callback fires; a simulator shares its host's network, so iOS stops a local forwarder between app and gateway and returns to the app instead. Passes when the row reads as a temporary state without asking to pair again, then reads _Connected_ on the same pairing.                                                                                                                                                                                                       |
| Photo copies (Android)  | Puts invented photos in the phone's library (a small JPEG, a JPEG taken with the phone turned and carrying a location, a HEIC as an iPhone saves it), turns Photos on in phone setup on mobile data, allows every photo in Android's own dialog and turns on _Find photos by what they show_. Passes when no copy is sent before Wi-Fi is back, then the gateway serves an upright JPEG of each, at most 768 pixels a side and without EXIF, a photo taken later gets one by itself, a deleted photo goes from the gateway, and _Delete copies_ removes the copies but keeps the photos' documents. |
| Chosen photos (Android) | Puts three invented photos in the phone's library and turns Photos on in phone setup, choosing only the newest in Android's own picker. Passes when the app says it reads only the chosen photos and the gateway indexes that one alone, then (from Android 15) also the oldest once it is added in Android's settings, although the app had already read past it, and all three once every photo is allowed. Needs Android 14, the first version with this choice; skipped below it.                                                                                                               |
| Source dates            | On a gateway of its own: a mail source that stopped says so, names the watch waiting on it and shows through when it was complete; a phone that sent nothing for weeks is kept waiting for, and another is set aside and waited for again, with the gateway checked after each answer; last, the phone in the test turns Photos on and its own report comes back as the date its photos were last looked at.                                                                                                                                                                                        |
| Pictures                | On a gateway of its own, from nothing chosen to off again: image search (the question before pictures leave the gateway, Cancel, the count), image descriptions (a failed picture and _Try these again_, _Describe all again_), older pictures (Stop, _Try again_, the question before a whole source is read again), a resync of _Only PDFs_ that fails, is tried again and is stopped, a picture found by what it shows, opened and cited in an answer, then both models cleared. Each tap is followed by a check of what the screen then says.                                                   |
| Choose a language       | Android only. Opens Settings, taps _Language_, picks French, then goes back to the phone's own language. It passes when Settings redraws in French with French shown as the choice, and then in the first language again.                                                                                                                                                                                                                                                                                                                                                                           |

Signing in to a source leaves the app for a browser, so its tests are apart
from these: `android/sign-in-tests/` drives the app and the emulator's own
Chrome from a separate process, against the fixture gateway of
`scripts/run-android-e2e.sh`, and the Android lane runs them after the
journeys.

The gateway serves the `e2e-minimal` universe (`evals/universes/e2e-minimal/`,
see `docs/universes.md`), a corpus small enough for a hosted runner to embed in
a few minutes; the searched document is its Granola note _Acme Q3 Planning_.
The agent's answer is the `default` universe's recorded scenario
`temporal-recall`, replayed by the gateway's replay backend, so no model runs.
The only model involved is the embedding model the gateway needs to index the
corpus for `POST /search`.

The folder journey uses an invented parent with 65 child folders in the same
universe. It checks the real provider catalogue returns 50 items followed by
15, rather than supplying an oversized response. Source-filter authoring
requires `OMNESIS_EXPERIMENTAL=1`, so the iOS script runs this journey in a
phase of its own: after the main journeys it restarts its throwaway gateway on
the corpus it already indexed with the gate on. The main journeys keep the
gateway the environment asks for, and no running gateway or operator
configuration changes. This is experimental filter-authoring coverage.
The provided-bookmark snapshot checks rendered consumption of a saved
position. The journey checks that real touch input records and restores it.

The Android journeys that switch Image Understanding on for the phone's own
photos run after the main ones, on the same gateway started again with
`OMNESIS_EXPERIMENTAL=1`.

The picture journeys run last, on a gateway that holds only the invented
pictures of `packages/collector/src/e2e/picture-stage.ts`
(`scripts/picture-gateway.sh`). That program also runs
the scripted models and collectors, and answers a control port through which a
test holds the models part-way, so a count such as "1 of 3 pictures described"
stays on screen until the test lets it go on. These tests are one journey in
several steps, in the order of their names, and each starts where the last one
left the gateway: when one fails, the retry starts all of them over on a new
gateway.

The source-date journeys run before them, also on a gateway of their own.
`packages/collector/src/e2e/source-dates-stage.ts` pairs a computer and two
phones, has them report on invented sources, sets a watch whose deadline
passes, and moves the dates of the computer and the old phone back in the
gateway's database, because nobody can wait two weeks for a phone to be missed.

Every other journey is independent. Pairing starts from an app with no stored
credentials. The others start paired with a device credential of their own:
the test mints a pairing code and hands it to a DEBUG launch seam — on iOS it
redeems the code itself and passes the credential in `DEMO_PAIRING_JSON`, on
Android the test, which runs inside the app's process, offers the code to
`DebugPairingSeed` and the app runs the real pairing exchange (never from launch
extras, which any other app could send to the exported activity). Android runs
each test in its own instrumentation with the app's data cleared (the test
orchestrator), so a failed journey leaves nothing behind for the next.

On iOS, DEBUG launches for UI automation set `DEMO_PLAIN_GLASS=1`, which
draws the pre-iOS 26 material instead of Liquid Glass: XCTest waits for the app
to report its animations idle before each tap, and glass never does.

The older on-demand UI tests beside the journeys (`PushTapUITests`,
`AgentScrollUITests`) are not in the CI set: the push-tap harness does not pass
on a hosted simulator yet, and the scroll stress test runs for over twenty
minutes there. Run them directly with `xcodebuild -scheme OmnesisDemoUITests
-only-testing:OmnesisDemoUITests/<class> test`.

Photos on Android is the only phone source added in a journey. Each of the
others (Apple Health, Health Connect, …) ends in an operating-system permission
sheet of its own — Health Connect's cannot be granted from a test at all
(`android/AGENTS.md`) — so it needs its own design, and so does a notification
tap on either platform.

## How the tests find things

Tests locate controls by accessibility identifier on iOS
(`.accessibilityIdentifier`) and by test tag on Android (`Modifier.testTag`),
never by position. The identifiers are named after what the control is for and
are shared between the platforms where the control exists on both:

| Identifier                                              | Control                                                      |
| ------------------------------------------------------- | ------------------------------------------------------------ |
| `onboarding.pair`                                       | _Pair with your gateway_ on the first screen                 |
| `pairing.moreOptions` (iOS), `pairing.manual` (Android) | the way from the scanner to manual entry                     |
| `pairing.pasteJSON.field`, `pairing.pasteJSON.submit`   | the pairing-payload field and its Pair button                |
| `pairing.confirm`                                       | Pair on the confirmation sheet                               |
| `phoneSetup.choose`, `phoneSetup.skip`                  | _Choose what to add_, _Skip for now_                         |
| `menu.toggle`, `menu.<destination>`                     | the menu button and each menu row (`menu.search`, …)         |
| `search.field`, `search.result`                         | the search box and each result row                           |
| `sources.add`, `addSource.phoneSources` (iOS)           | the add button on Sources, and _Sources this phone collects_ |
| `agentComposer`, `agentSendButton`                      | the Ask composer and its Send button                         |

Renaming or removing one of these breaks a journey on purpose. Change the
identifier and the test together.

## Running them locally

Both platforms boot the gateway themselves, on port 17720 with its state under
`/tmp/omnesis-mobile-journeys/`, and stop it when they finish. Neither touches
any other gateway.

**iOS** needs macOS with Xcode 26, XcodeGen and an `iPhone 17` simulator
(override with `OMNESIS_JOURNEY_IOS_SIMULATOR`):

```bash
scripts/run-mobile-journeys.sh ios
OMNESIS_JOURNEY_ONLY=MobileJourneyUITests/testAskingTheAgentShowsItsAnswer scripts/run-mobile-journeys.sh ios
OMNESIS_JOURNEY_ONLY=SourceFilterFolderGestureUITests/testRealFolderSwipesRetainPageTwoAndSelectedReference scripts/run-mobile-journeys.sh ios
```

**Android** needs an emulator already running (the journeys reach the gateway
on the host at `10.0.2.2`), JDK 17 and the Android SDK:

```bash
emulator -avd <your-avd> -no-snapshot &
adb wait-for-device
scripts/run-mobile-journeys.sh android
OMNESIS_JOURNEY_ONLY=MobileJourneyTest#searchListsAMatchingDocument scripts/run-mobile-journeys.sh android
OMNESIS_JOURNEY_ONLY=PictureJourneyTest scripts/run-mobile-journeys.sh android
```

The first run on a machine without `~/.config/omnesis/models/` downloads the
embedding model (about 150 MB) into `~/.cache/omnesis-journeys/` and checks its
SHA-256.

A failed journey is retried once (`OMNESIS_JOURNEY_RETRIES=0` turns that off).
In CI, an emulator whose process dies counts as that retry: the lane relaunches
it with `OMNESIS_JOURNEY_EMULATOR_OPTIONS` and runs the same journeys again.
Locally, restart your own AVD.
After a failure, `/tmp/omnesis-mobile-journeys/artifacts/` holds a screen
recording of the whole run, the failure screenshots (inside the `.xcresult`
bundle and exported to `failure-attachments/` on iOS, where the recording, the
bundle and the xcodebuild log are kept per phase, `stable`, `filters`, `dates-<attempt>` and `pictures-<attempt>`;
`failure-screenshots-<phase>/` on Android, with the Compose semantics tree in `logcat-<phase>.txt` under the
`OmnesisJourney` tag), the test reports and the gateway's logs, with any stall
profiles the gateway kept in `gateway-logs/stall-profiles/` (see
`docs/stall-investigation.md`). On iOS, `app-touch-<phase>.log` adds where each tap
landed, the views it hit, the state every gesture recogniser on it reached,
and which menu actions ran: the journeys launch the app with
`DEMO_TOUCH_LOG=1`, which only a DEBUG build reads. `network-stalls/` holds,
for each of the first three failures, a stack sample of the simulator's
trustd and securityd, the app and the test runner, taken as the failure is
reported, with the simulator's security and network log and RunningBoard's
log (`runningboard.log`) for the minutes before, and
`network-stalls/trust-service.log` holds trustd's log since the simulator
booted.

Every TLS handshake in the simulator, the app's and the test runner's, waits
for the simulator's trust service (trustd) to evaluate the gateway's
certificate. A freshly booted
simulator's trustd fetches newer trust data from Apple's MobileAsset servers
when it starts and again whenever a new catalog is announced, several times
during a run. Installing it stops every evaluation: new pinning rules are
written into trustd's pinning database in one exclusive transaction, which
every evaluation reads, and a new trust store makes trustd exit so that a new
trustd can load it. On a hosted runner either has stopped every handshake for
minutes, at any point in the run. So before the simulator boots, the CI job
runs `scripts/ci/ios-trust-asset-block.sh block`, which makes those servers
unresolvable on the runner (the simulator resolves names through the host),
and trustd keeps the trust data the simulator runtime ships with. The job's
`report` step lists the questions it refused and warns if trustd updated its
trust data anyway.

The cloud pairing job takes the same block and report. Its tests make no TLS
connection, but the Demo app's account scene evaluates its fixture gateway's
certificate before it draws, on the main thread, so a trust service that does
not answer keeps the whole app from responding. If a test there fails, the
artifact's `trust-service.log` holds trustd's log since the simulator booted.

Before the first journey `scripts/ci/wait-ios-trust-service.mjs` also waits
until the newest trustd has loaded its trust store without announcing an exit,
which covers a run without the block, such as a local one. A trustd that has
announced its exit is asked to leave at once, and the lane fails, naming
trustd, if it has not settled within ten minutes
(`OMNESIS_JOURNEY_TRUST_TIMEOUT`, in seconds).

A touch that ends `cancelled` with `_UISystemGestureGateGestureRecognizer`
recognised was taken by the system for one of its own gestures: the control
under it may show its pressed state, but its action never runs. It happens now
and then on a simulator, so each iOS journey step that taps the menu button, a
menu row, the Settings gear, the composer or Send checks the one thing that
tap's action changes, and taps again when it did not change. `DEMO_CANCEL_TOUCHES=2`
(touch ordinals, counting from 1) makes a DEBUG build cancel those touches the
same way, to prove that a step does. The cloud pairing interaction tests'
connection-status steps use the same helper, `retap` in
`ios/UITests/OmnesisDemoUITests/Retap.swift`.

## In CI

`.github/workflows/mobile-journeys.yml` runs Android journeys on every push to
`main` and iOS journeys twice daily at 03:17 and 15:17 UTC. Manual dispatch
selects either or both platforms. Pull requests run the corresponding platform
when they change its app or the shared machinery (the journey script,
`synth-gateway.sh`, the picture and source-date stages, the `e2e-minimal` universe, the replay scenarios, the
workflow). The iOS lane uses two `macos-26` runners at once: one job builds
the app, boots the gateway and runs the journeys, and a second runs the cloud
pairing interaction UI tests (`CloudPairingInteractionUITests`), which drive
the Demo app's fixture scenes and need no gateway. Each job has its own time
limit, so neither waits for the other. The Android lane boots an
API 34 emulator with KVM on `ubuntu-latest`, rendering through ANGLE
(`-gpu swangle_indirect`): with SwiftShader's own GL or guest rendering, the
emulator process dies while the app draws its Ask screen. Neither lane needs a
secret.

Each main commit has its own concurrency group, so a newer push cannot replace
an older pending journey run. A newer commit on a pull request replaces its
older run. Scheduled and manual runs keep separate groups by event, ref and
commit; repeated manual dispatches of the same revision share one pending slot,
regardless of the selected platforms, and do not cancel a running dispatch.

The iOS journeys run through `scripts/ci/macos-interactive-job.sh`, which
starts the lane as an Interactive launchd job in the runner's logged-in
session. Every process a hosted macOS runner's step starts inherits the runner
agent's utility scheduling class (base priority 20), while the simulator's
processes run at 31 and above. On the 3-core runner, with the simulator busy,
a gateway in that class is runnable but gets a few percent of a core, and its
event loop stalls for up to a minute: long enough for the app's request to time
out. As an Interactive job, the lane, the gateway and the collector run at the
default priority, level with the simulator.

A manual run picks its platforms:
`gh workflow run mobile-journeys.yml --ref <branch> -f platforms=android`
(`both`, `ios` or `android`).

A lane passes only when every journey it selected ran and passed: a skipped
test fails it.

The lanes are not part of `full-validation`, so the README badge keeps
reporting the full suite alone. On failure, the job uploads everything listed
above as the `ios-journeys` or `android-journeys` artifact; the cloud pairing
job uploads its xcresult bundle and xcodebuild log as `ios-cloud-pairing`.
Both iOS jobs first wait until Xcode itself lists the booted simulator
(`scripts/ci/wait-ios-destination.mjs`), then run `xcodebuild` through
`scripts/ci/xcodebuild-ui-tests.mjs`. That runs it once more only when it ended
before any test started, for one of three reasons: XCTest's UI test runner
failed to initialize (on a loaded simulator it can time out waiting for
accessibility); the simulator killed the runner before it connected to Xcode
("operation never finished bootstrapping", when the runner's first launch
outlasts the time RunningBoard gives it to initialize); or Xcode could not find
the simulator, in which case the wrapper first waits for Xcode to list it
again. The three share the one extra attempt. When the runner failed to start
or was killed, the wrapper first prints the simulator's state, the host's load
and memory, the busiest processes and how long the attempt took. The first
attempt's result bundle is kept beside the second, its name ending in
`-runner-not-initialized.xcresult`, `-runner-killed.xcresult` or
`-destination-lost.xcresult`.
The wrapper never retries a test failure: a failed journey gets the one retry
described above, from xcodebuild itself, and a failed cloud pairing test none.

Once XCTest has launched the app, the test runner asks the simulator's
RunningBoard for a background assertion that keeps the app running while the
runner drives it, and waits ten seconds for it, a limit XCTest fixes. It is
usually granted in milliseconds, but a loaded hosted simulator's RunningBoard
can be busy for about a minute, and the launch then fails with "Timed out while
acquiring background assertion" before the journey has done anything.
xcodebuild's own retry of the journey starts a second later, inside the same
busy minute. So the journeys launch the app through `LaunchingUITestCase`
(`ios/UITests/OmnesisDemoUITests/`): when that timeout is the only issue a
launch recorded, it terminates the app, waits for it to exit and 30 seconds
more, prints a `Journey launch:` line, and launches it once more. Any other
launch failure, or the timeout again, fails the journey as before.
`LaunchingUITestCaseTests` checks that decision with scripted launches and runs
with the stable journeys.
