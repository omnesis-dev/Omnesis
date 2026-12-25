# Omnesis Android — agent guide

Native Kotlin + Jetpack Compose client for the Omnesis gateway at feature parity
with the iOS app, including device-hosted health ingestion (`:feature-health`
syncs Health Connect to the gateway the way iOS hosts Apple Health). Built and
validated entirely from the CLI — no Android Studio on the critical path — mirroring
how `ios/` is driven by xcodegen + xcodebuild. **The iOS app under `ios/` is the
canonical reference** for behavior and the wire contract; port its
Transport/Pairing/UI split idiomatically.

The full plan lives at `~/.claude/plans/gentle-inventing-balloon.md` (+ a companion
design doc in the same dir). Read it before non-trivial work.

## Environment

Source the env helper before any gradle/adb/emulator command:

```bash
source android/scripts/android-env.sh
```

It locates JDK 17 (Homebrew `openjdk@17`, keg-only) and the Android SDK
(`~/Library/Android/sdk`, compile/target SDK 36) and puts `adb`/`emulator`/
`sdkmanager` on PATH. Builds use the **committed Gradle wrapper** (`./gradlew`,
pinned to Gradle 8.11.1) — never a system Gradle.

## Google Play feature policy

The `play` flavor excludes experimental conversation recording. Keep
`CONVERSATION_RECORDING_ENABLED=false`, its microphone foreground-service
permission and recording service/activity/tile absent from the merged Play
manifest, and its routes, session availability and launcher shortcut disabled.
The `full` flavor retains conversation recording for development and self-built
installs. Ordinary voice notes, dictation and watch capture remain available in
both editions; do not gate their microphone permission or capture paths.
`verifyPlayReleasePolicy` guards the upload bundle against regressions.

## Build & run

```bash
cd android
./gradlew :app:assembleFullDebug        # self-built edition, including Call Log
# -> app/build/outputs/apk/full/debug/app-full-debug.apk

# boot the arm64 AVD (first cold boot ~30s):
emulator -avd omnesis_pixel -no-snapshot -no-boot-anim -gpu auto &
adb wait-for-device
adb install -r app/build/outputs/apk/full/debug/app-full-debug.apk
adb shell am start -n dev.omnesis.android/.MainActivity  # use your application id for a custom build
adb exec-out screencap -p > /tmp/omnesis-android-shots/NN-screen.png
```

For an independently signed install, use a package id you control. The ignored
`android/local.push.properties` may set `OMNESIS_ANDROID_APPLICATION_ID`; the
`omnesis push setup` wizard writes it alongside Firebase client values. The app
namespace stays `dev.omnesis.android`, but launch commands and shortcut targets
must use the resulting application id. See `android/README.md`.

Logs: `adb logcat -s Omnesis:* OkHttp:*`. The emulator reaches a gateway on the
host at **`10.0.2.2`** (not `localhost`).

## MANDATORY — render and review every view yourself

This is the Android analogue of the iOS preview + snapshot self-critique loop, and
it is **non-negotiable**: visually verify every screen you build before claiming it
done, and **never present the user a layout you have not looked at yourself.**

PNGs are produced by **explicit `captureRoboImage` cases**, not by a `@Preview`
scanner — Roborazzi here renders only the composables a test hands it. Each surface
has a `*ScreenshotTest.kt` under
`app/src/test/kotlin/dev/omnesis/android/screenshots/` (and one in `:feature-health`)
whose `@Test` methods call a local `capture(name, dark) { … }` helper wrapping
`captureRoboImage(filePath = "src/test/roborazzi/$name.png") { … }`. **`@Preview`
annotations on the production composables are NOT what gets rendered** — adding a new
`@Preview` produces no PNG. To cover a new state you add an explicit `captureRoboImage`
case to the matching `*ScreenshotTest.kt` (cover each meaningful state **and light +
dark**). Then record the PNGs and `Read` each one:

```bash
./gradlew :app:recordRoborazziPlayDebug # -> app/src/test/roborazzi/*.png (tracked goldens)
```

Critique alignment, truncation, overflow, contrast, dark mode, and empty/error/
loading states. Iterate until correct.

The recorded PNGs are the **tracked goldens**: each `captureRoboImage` writes to
`filePath = "src/test/roborazzi/<name>.png"` (under `:app` and `:feature-health`),
a committed dir — so the app's `verifyRoborazziPlayDebug` (or a library module's
`verifyRoborazziDebug`) can compare a fresh render against a checked-in baseline
in CI (`android.yml`, below). `recordRoborazziPlayDebug` rewrites the app goldens;
the verify run's diff/actual/compare artifacts go to the gitignored
`build/outputs/roborazzi-compare/`, never the tracked dir. **A golden only catches
*drift* from its first capture** — so when you record a NEW or changed golden, you
must `Read` it and self-critique it before committing, or an already-wrong first
render becomes the baseline and the bug is locked in.

### Page layout

Settings and every page that manages one thing share one layout, built from `app/src/main/kotlin/dev/omnesis/android/ui/common/GroupedPage.kt`:

- One background per page, sheets included; rows sit on raised groups, never on two tones.
- What the page is about stands on the background in a `PageHeader` (name, status, one sentence). Groups follow in the
  order the owner needs them: a problem and its fix, the main content, everyday actions, occasional ones, technical
  details behind one row, and what cannot be undone alone at the end.
- Hairlines run between rows of a group only, from the row's text to the same inset on the right, with none after the
  last row, beside a heading or around a card inside a card.
- At most one filled button. Cancel is neutral; red is for what takes something away.
- A chevron means that a page opens. A result or an error appears next to what was pressed.

### Bridging the screenshot loop from a non-macOS box

The Android SDK + AGP-downloaded `aapt2` ship only for `linux-x86_64` and macOS —
there is **no `linux-aarch64`** build — so on an aarch64 Linux box even
`./gradlew test` fails its resource transform. `scripts/android-render.sh` bridges
the whole loop to a configured macOS build host over `ssh` (the Android analogue
of `scripts/ios-snapshot.sh`): it rsyncs the **uncommitted** `android/` tree to a
dedicated scratch checkout on the host, runs the Roborazzi suite there with the
Android toolchain exported inline, and rsyncs the PNGs **back** to `/tmp` for you
to `Read`.

```bash
export OMNESIS_EPIC_MACOS_HOST=<your-macos-ssh-alias>   # unset → a clear error; never guessed
scripts/android-render.sh            # record all goldens → /tmp/omnesis-android-shots
scripts/android-render.sh --verify   # CI-style compare against the tracked goldens
```

It refuses to rsync onto live state: the scratch path is resolved on the host and
hard-rejected if it is a `_work` runner clone, the host HOME, or a `.omnesis-primary`-
marked primary checkout. It never pushes/commits on the host — all git mutations
stay with the caller.

> **Every infinite animation MUST be gated on `LocalInspectionMode.current`.** Each
> test's `capture()` helper renders inside `CompositionLocalProvider(LocalInspectionMode
> provides true)`, so any `rememberInfiniteTransition` / looping `LaunchedEffect` that
> does **not** check inspection mode never idles and **hangs the native screenshot
> capture forever** (you'll see a Gradle worker pinned at ~97% CPU writing zero PNGs).
> Pattern: `if (LocalInspectionMode.current) { /* freeze at a representative frame */ }
> else { rememberInfiniteTransition(...) }` — see `AgentBubbles` (the citing pulse and
> the thinking dots/shimmer). See the gotchas below for how to bisect a hang.

### Fast inner loops (native lanes)

The Roborazzi lane above is the *visual* gold-standard, but it renders Compose to PNGs and is the slow lane. For a **pure-logic** change (the transport decoders, pairing, an agent reducer/turn builder, the health normalizer/cursor) reach first for the **JVM-only logic lane**, which gives sub-second feedback with **no emulator and no Roborazzi render**:

```bash
export OMNESIS_EPIC_MACOS_HOST=<your-macos-ssh-alias>
scripts/android-logic.sh                                 # the core pure-logic JVM modules
scripts/android-logic.sh --module :feature-health        # one module's testDebugUnitTest
scripts/android-logic.sh --tests dev.omnesis.android.transport.dto.DtoDecodeTest
```

`scripts/android-logic.sh` mirrors `android-render.sh`'s bridge shape (env-host + path-guard + rsync-up) but runs `./gradlew <module>:testDebugUnitTest` — the plain-JVM unit lane, no AVD, no Robolectric Compose rasterisation. The default scopes to the modules whose tests are pure JVM logic (`:core-transport`, `:core-pairing`, `:core-designsystem`, `:core-setup`, `:core-wear-protocol`, `:wear-core`). A plain Kotlin/JVM module such as `:core-wear-protocol` or `:wear-core` has a single `test` task instead of `testDebugUnitTest`; the script picks the right one, and the CI `android-jvm` lane names each such module because the build-wide `testDebugUnitTest` does not reach it; the `:app` and `:feature-health` modules share a module with the slow Roborazzi screenshot tests, so narrow those with `--module` + `--tests` (e.g. `--module :feature-health --tests *HealthNormalizerTest`). With `--module` on an application module, `--assemble` also packages its debug APK (`--module :wear --assemble`), which proves the manifest merges and the code dexes. `--task <gradle task>` (repeatable, with `--keep-going` to run them all past a failure) runs exactly the tasks a CI lane names when no other option reaches them: the other app edition's unit tests (`--task :app:testFullDebugUnitTest`), a release bundle (`--task :wear:bundleRelease`).

The scratch checkout is kept **warm**: the script rsyncs into a persistent dir (default `~/omnesis-android-logic` on the host, override with `OMNESIS_EPIC_MACOS_ANDROID_LOGIC_WORKTREE`) and **preserves the Gradle build cache** across runs (it excludes `.gradle` / `build` from the up-sync, so the host's caches survive) and opts into the **configuration cache** (`--configuration-cache`, a lane-local flag — `gradle.properties` keeps it off globally so the Roborazzi/CI lanes are unaffected). So a repeat run skips the configuration phase and most recompilation. Use this lane while iterating on logic; the Roborazzi lane to self-critique a UI change.

## Robolectric runtime dependencies

`prepareRobolectricRuntime` resolves the instrumented Android SDK jars through
Gradle and stages them under `android/build/robolectric-runtime` before JVM tests.
Robolectric reads that directory without downloading artifacts inside test JVMs;
Gradle owns dependency caching, repository access and download failures.

Project dependencies try Google's hosted Maven Central mirror before Central;
plugin repositories retain their separate configuration. Missing mirror metadata
(404) can fall through to Central, but a mirror server failure can stop resolution.
Once metadata comes from a repository, Gradle also looks there for its artifacts,
so an absent artifact does not guarantee fallback to another repository.
The Android CI repository fixture uses the committed settings and prepared,
checksummed Gradle distribution with loopback-only artifact servers to verify
rate-limit isolation, metadata fallback, offline reuse and fail-closed behavior.

The inventory includes explicit test SDKs and the manifest default SDK 26 used
by library tests without a `@Config` SDK override. When updating Robolectric,
changing a manifest default or adding a tested SDK level, update the coordinates in
`android/build.gradle.kts` and the SDK inventory in
`RobolectricRuntimeDependenciesTest`. Its plain JVM checks use Robolectric's real
SDK resolver, so a missing or mismatched jar fails without a network fallback.
Android JVM CI failures retain XML and HTML reports as `android-jvm-failures`.

## Tests (rigor matches iOS)

- **Unit** (`./gradlew test`, JVM/Robolectric): port the iOS unit tests —
  `PairingPayload`, `PairingService` (with an `InMemoryStore`), `SSEFrameParser`,
  `AgentTurnBuilder` / the agent-coordinator ephemeral gate, `LeafCertPinner` digest
  accept/reject, DTO decode from captured gateway JSON (OkHttp `MockWebServer`), and
  the `GatewayException` classifier.
- **Screenshot**: `:app:recordRoborazziPlayDebug` (record the tracked goldens) /
  `:app:verifyRoborazziPlayDebug` (compare against them — what CI runs). The
  unflavored task names remain correct for library modules such as
  `:feature-health`. `scripts/android-render.sh` bridges both forms to a macOS host.
- **Live-gateway E2E** (the port of `ios/Tests/.../GatewayLiveE2ETests.swift`):
  `scripts/run-android-e2e.sh` boots a synth gateway on a high port and runs the real
  transport clients against it on the **host JVM** (`:core-transport` unit tests, no
  emulator), reaching it at `https://localhost:<port>` with the leaf certificate pinned.
  The `*LiveE2ETest` classes in `core-transport/.../transport/e2e/` cover one area each;
  `LiveGateway` hands them the paired phone and the ids of what
  `scripts/ci/native-live-fixture.sh` made beside the universe (agent connections,
  watches, recordings, a conversation and two computers to add sources on). A new
  client method gets a case there, a new class goes in the script's `run_suite` list,
  and a write puts back what it changed.
  A green E2E is a **per-phase gate**.
- **Signing in through a browser**: the same script runs `:sign-in-tests` when the
  machine has an emulator with Chrome: it uses the one that is running, or starts the
  first phone AVD read-only and stops it (`OMNESIS_ANDROID_E2E_EMULATOR=only` runs
  nothing else, `off` leaves it out, `OMNESIS_ANDROID_E2E_ONLY=<method>` picks a test).
  The tests pair the installed app, add a source and approve or decline on the
  provider's page, then check the app is back in front. They run in a process of their
  own, because Android never freezes, stops or destroys an app that is being
  instrumented. Screenshots land in `/tmp/omnesis-android-sign-in`.

### Tier B — instrumented Health Connect round-trip

`:feature-health` ships a self-contained androidTest APK (library-module
testing) that runs the production `HealthConnectSource` against the **real**
Health Connect provider — the layer the JVM fakes can't cover. One `@LargeTest`
(`HealthConnectRoundTripTest`) plays both writer and reader: it seeds invented
records (`SyntheticHealthData`: weights, steps, a multi-sample heart rate, a
staged sleep session) via `insertRecords`, drains them through the production
sync path, and proves the provider honors the whole cursor model — baseline
read → changes-token delta (including the fan-out pre-delete tombstone page) →
deletion tombstones.

- **Run (connected — the verification lane)**: boot the AVD, then
  `./gradlew :feature-health:connectedDebugAndroidTest` (green run ≈ 20 s warm).
- **Run (CI-style, Gradle Managed Device)**:
  `./gradlew :feature-health:tierbDebugAndroidTest` — Pixel 7, API 34 google
  image; the first run downloads the system image (slow).
- **Health permissions cannot be `pm grant`-ed.** `android.permission.health.*`
  is owned by Health Connect; only its consent UI can flip them.
  `HealthPermissionGate` fires the request — the permission contract's intent
  on the APK-provider path (API < 34), plain `Activity.requestPermissions` on
  the framework module (API 34+, where the contract yields the synthetic
  `ActivityResultContracts.RequestMultiplePermissions` action that only a
  `ComponentActivity`'s result registry can dispatch — a raw
  `startActivityForResult` throws `ActivityNotFoundException`) — then drives
  the sheet with UiAutomator in priority order: "Get started" → "OK" (clears
  any system dialog overlaying the sheet) → "Allow all" (clicked once) →
  unchecked per-type toggles → bounded scroll → "Allow" → "Done". The confirm
  click comes **after** the toggles ("Allow" earlier grants only what's
  toggled), and scrolling is **bounded** because HC's list keeps reporting
  scrollable content at the bottom — an unbounded scroll loop starves the
  confirm click forever. On failure the gate screenshots to the test app's
  external-files dir and the test **skips** (`AssumptionViolatedException`)
  rather than fails; manual fallback: Health Connect → App permissions →
  allow everything for the test app, re-run.
- **Clean slate without nuking grants**: setup/teardown delete leftovers by
  `clientRecordId` prefix (`omnesis-tierb-`). Never `pm clear` the provider —
  that wipes the permission grants.
- **Quirks**: the androidTest APK needs `testOptions.targetSdk` set (it
  otherwise defaults to minSdk 26, and Android 15 overlays a
  DeprecatedTargetSdkVersionDialog that blocks the consent sheet);
  `selfPackageName` passed to the source must NOT be the test package — the
  seeded rows carry the test package as `dataOrigin` and self-origin filtering
  would drop them all; record types newer than the device's HC module
  (Mindfulness on the API 35 image) surface as
  `UnsupportedOperationException`/`LinkageError` and the engine skips them
  per-type; a blank host activity stays RESUMED throughout so reads don't need
  the background-read grant; AGP uninstalls the test APK after each connected
  run, so every run redoes the consent dance (idempotent — already-granted
  state skips the UI entirely).

## Gotchas / hard-won lessons

Things that have bitten agents working in this module. Read before testing.

### Roborazzi screenshots

- **Record mode actually renders; the normal test lane does not.** `:app:testPlayDebugUnitTest`
  runs with `roborazzi.test.record=false`, so `captureRoboImage` is a **no-op** — the
  composable is never rasterised. A green `test`/unit-test task therefore tells you
  **nothing** about whether a screen renders. Only `:app:recordRoborazziPlayDebug`
  (`roborazzi.test.record=true`) truly renders. Always record + `Read` the PNGs.
- **Infinite animations hang record mode** — see the boxed rule above. Symptom: a Gradle
  worker (`GradleWorkerMain` / `Gradle Test Executor`) pinned near 97% CPU for minutes
  with **no newly written** files under `app/src/test/roborazzi/` (the run may rewrite the
  first N PNGs, then stall on test N+1). Fix: gate the animation on `LocalInspectionMode.current`.
- **The subtle one: indeterminate progress spinners.** A raw indeterminate
  `CircularProgressIndicator` animates forever and hangs capture just like a
  `rememberInfiniteTransition` — but it's easy to miss because it looks static. **Always use
  `OmSpinner` (`core-designsystem`), never a raw `CircularProgressIndicator`** — `OmSpinner`
  renders a static determinate arc under `LocalInspectionMode` and the live indeterminate
  spinner otherwise. Any loading-state screenshot built on a raw spinner will hang.
- **Every screenshot test's `capture()` helper MUST wrap content in
  `CompositionLocalProvider(LocalInspectionMode provides true)`.** This is the linchpin —
  `OmSpinner` and every `if (LocalInspectionMode.current)` gate only freeze when inspection
  mode is actually set, and Roborazzi does **not** set it by default. If one test class's
  helper sets it and another's doesn't, the second class hangs on its first loading/animated
  state even though identical components render fine in the first. When adding a new
  screenshot test class, copy the helper shape from an existing one and keep the wrapper.
- **Timed transitions race the capture.** The capture runs on the wall clock, so a `delay` in
  a captured composable fires if the runner stalls, and the PNG shows a later state than the
  golden. Route such a delay through `agentHold()` and set `LocalAgentTimersFrozen provides true`
  in any `capture()` helper that renders the agent transcript. `LocalInspectionMode` can't gate
  these: tests that drive the timers with a manual frame clock run under it too.
- To **find** a hanging test, don't record the whole class — bisect with a method-level
  filter. **Use the Kotlin method name, not the `capture("…")` PNG name** (a wrong name
  fails fast with `No tests found for given includes`, which masquerades as a build error):
  ```bash
  ./gradlew :app:recordRoborazziPlayDebug \
    --tests "dev.omnesis.android.screenshots.AgentParityScreenshotTest.citations_drawer_populated_light"
  ```
- **CI runs the Android lane (`android.yml`).** Full validation calls this reusable
  workflow for every pull request and push to `main`: the JVM, policy and bundle lanes on
  GitHub-hosted Linux, the Roborazzi render on arm64 macOS (the goldens rasterise differently
  elsewhere). It runs
  both app flavor unit suites, release policy and bundle checks, Roborazzi verification,
  and live-gateway E2E. It FAILS loudly if the JDK 17 / Android SDK toolchain is
  unreachable (required dependency, never a silent skip). CI **verifies** (compares
  against the committed goldens) — it does **not**
  record. So a UI change that isn't re-recorded + reviewed locally reddens CI on the drift.
  The local record-review loop is still yours: CI catches *drift from* a golden, but only a
  human/agent eyeballing a *newly recorded* golden catches a wrong first render.
- **`--rerun-tasks` to force a re-record.** When the test task is `UP-TO-DATE` (cached
  from a prior identical build) it won't re-execute and no PNGs are written. Add
  `--rerun-tasks`, or delete the golden dir first. (`scripts/android-render.sh` passes
  `--rerun-tasks` for you.)
- Capture path: tests write `src/test/roborazzi/<name>.png` (module-relative →
  `app/src/test/roborazzi/`, `feature-health/src/test/roborazzi/`) — a **tracked** dir so
  the goldens are committed and `verifyRoborazziDebug` has a baseline. The verify run's
  diff/actual/compare images go to the gitignored `build/outputs/roborazzi-compare/`.

### Emulator interaction (adb)

- **`adb input text` silently drops characters** on long or special strings (JSON, hex
  fingerprints). For anything non-trivial, type **per character** with keyevents
  (`adb shell input keyevent`: digits `0-9` → 7..16, `a-f` → 29..34). The host clipboard
  does **not** sync into the emulator, so paste isn't an option either.
- **Edge-swipe gestures collide with Android's system back-gesture.** A swipe that starts
  at the extreme screen edge (e.g. opening the citations drawer by swiping left from the
  right edge) is swallowed by the OS and navigates **out of the app** to the launcher.
  Start the swipe a little inset from the edge, or drive the in-app affordance directly
  (tap the sticky-tab pill).
- Standard loop: `adb install -r …/app-debug.apk` → `adb shell am force-stop
  <application-id>` → `adb shell am start -n <application-id>/dev.omnesis.android.MainActivity` →
  `adb exec-out screencap -p > shot.png`. Confirm focus with
  `adb shell dumpsys window | grep mCurrentFocus`.

### Networking

- The emulator reaches a gateway on the **host** at `10.0.2.2` (not `localhost`).
- It reaches a **Tailscale** gateway (e.g. a remote gateway host) directly at the tailnet IP —
  no `10.0.2.2` rewrite needed for those.
- The live gateway may **predate the `android` device-kind**; pair as `kind:"ios"` until
  the gateway is new enough to accept `android`.

### Build hygiene

- **Stale `* N.class` duplicates** (`Type X is defined multiple times`) fail the
  `assembleDebug` dex-merge (but not `compileDebugKotlin` or unit tests) after a killed
  Gradle run. Fix:
  ```bash
  ./gradlew clean
  find . -path '*/build/*' -regextype posix-extended -regex '.* [0-9]\.[a-z]+' -delete
  ```
- **Transient `R.jar` transform failures** (`Failed to transform R.jar … StructureTransformAction`)
  are stale-intermediate flakes, **not** code errors — a `./gradlew clean` clears them.

### Shell

- **`timeout` is not on macOS** (it's `gtimeout` from coreutils, often absent). Don't wrap
  Gradle in `timeout` — the command just errors "command not found" and Gradle never runs.
- **Piping Gradle to `tail`/`head` masks its exit code** — `$?` reflects the last pipe
  stage, not Gradle. A run can print `BUILD FAILED` yet the pipeline reports exit 0. Grep
  the captured output for `FAILED`/`BUILD`/`error:` instead of trusting the exit code, or
  don't pipe.

## Architecture

Modules: `:app` (Compose UI + ViewModels + Hilt root + nav), `:core-transport`
(Retrofit/OkHttp clients, wire DTOs, `DeviceSocket` WS, `AgentEventSource` SSE,
`LeafCertPinner`/`PinnedOkHttp`), `:core-pairing` (`PairingPayload`,
`PairingService`, `SecureStore`), `:core-designsystem` (`OmnesisTheme`,
`SourceCatalog`, atoms), `:core-wear-protocol` (the contract the Wear OS app
and the phone app share for the watch relay: Data Layer paths, wire messages
and the pure policies both ends apply; a plain Kotlin/JVM library with no
Android dependency, ported from the iOS watch relay's shared files),
`:wear-core` (the Wear OS app's logic, a plain Kotlin/JVM library too) and
`:wear` (the Wear OS app itself; see "Wear OS app" below). MVVM + repository; Hilt DI; ViewModel + immutable
`StateFlow<UiState>`; OkHttp + Retrofit + kotlinx.serialization; Material 3 +
`ModalNavigationDrawer`. A `SessionManager` (the iOS `AppStore` analogue) rebuilds
the transport clients on pair/unpair/url-change.

### Launch intents are acted on once

The system hands an activity the intent that first opened it again on every
rebuild: a rotation, a relaunch after it killed the process, a task reopened
from the recent apps list. Later intents go to `onNewIntent` and never replace
it. `MainActivity` therefore routes every launch that opens a screen (the tile,
the shortcuts, the widget, notifications) through `OneShotLaunches`, and a new
entry point must do the same; never compare a launch only with the last one
handled. `MainActivityLaunchReplayTest` drives the real activity through
create, new intent, and a rebuild from saved state with the first intent, and
`:wear`'s `LaunchReplayTest` does the same for the watch screen (it runs on the
real `WearApp`, which the other watch tests avoid).

## Wear OS app (`:wear-core`, `:wear`)

The port of the Apple Watch app (`ios/Sources/OmnesisWatch/`, the canonical
reference). It holds no gateway credential and makes no gateway call: every
question, note and recording is relayed through the phone app over the Wearable
Data Layer, as `:core-wear-protocol` defines. It takes its application id and
version from `:app`'s evaluated configuration, because the Data Layer only
connects two apps with the same application id and signing key.

- `:wear-core` is the logic, a JVM library that cannot import Android: the ask
  router, the unified recorder, the two note flows, the outbox and its store,
  and `WatchCore`, which wires them and routes what the phone sends. It runs on
  the interfaces in `Ports.kt`, so its tests are plain JVM tests on fakes with a
  virtual clock. The fakes are its test fixtures (`src/testFixtures`), which
  the phone app's loopback tests use as well.
- The rest is `:wear`. `link/` is the Data Layer (`GmsPhoneLink`, and `PhoneListenerService`, which
  the system starts for every message and DataItem, running or not). `device/`
  is the microphone, the voice, haptics and the WorkManager retry.
- `ui/` is Compose for Wear OS, stateless over `WatchUiState`; `WatchApp` binds
  it to `WatchViewModel`. `surfaces/` is the tile and the complication.
- Wear Compose **Material 2.x** (1.4), the line built on the Compose runtime
  the BOM pins; Wear Material 3 needs a newer runtime than the rest of the build.

```bash
./gradlew :wear-core:test                # the watch logic, on any machine with a JDK
./gradlew :wear:assembleDebug            # -> wear/build/outputs/apk/debug/wear-debug.apk
./gradlew :wear:testDebugUnitTest        # manifest and UI-state tests (screenshots are no-ops here)
./gradlew :wear:recordRoborazziDebug     # -> wear/src/test/roborazzi/*.png (tracked goldens)
```

Every screen and state is captured on a small round, a large round and a square
display by `captureOnEveryWatch` (`wear/src/test/.../screenshots/`). A round
capture is a black disc on grey: anything outside the disc is cut off on a real
watch. Wear OS offers a third-party watch app no voice-assistant entry point, so
there is no counterpart to the Apple Watch app's Siri phrases; the tile, the
complication and the launcher are the ways in.

### The watch relay (`:app`, package `wear`)

The phone side of the Wear OS relay, the Android counterpart of iOS's
`WatchRelayReceiver`. The watch holds no gateway credential: every question, note
and recording reaches the gateway through this package. Read
`:core-wear-protocol` first; it is the contract, and the watch app is built
against it independently.

- **Pure orchestrators, no Android types** — `GatePublisher` (the dictation gate
  DataItem), `TextAskRelay`, `TextNoteRelay`, `QueuedRelayHandler`,
  `RecordingInbox` + `RecordingPipeline`, and `WearRelay`, which routes every
  watch event to them. They speak to the world through small ports
  (`WearGateway`, `WatchAsker`, `WatchNoteSaver`, `CaptureBackend`,
  `CaptureTranscriber`, `RelayNotifier`), so the whole relay runs in JVM tests
  over fakes (`RelayFakes.kt`).
- **Thin adapters** — `PlayServicesWearGateway` (the Data Layer), `RunnerWatchAsker`
  (the phone's own `VoiceAskRunner`, on its relay plans), `RepositoryWatchNoteSaver`
  (`NotesRepository`, surface `android-watch`), `SessionCaptureBackend`,
  `OnDeviceFileTranscriber` (the on-device recognizer reading a decoded recording),
  `SystemRelayNotifier`.
- **`WearRelayService`** only routes. Play services binds a
  `WearableListenerService` for the length of its callbacks and a question takes
  most of a minute, so relay work runs in an app-owned scope and
  `WorkManagerRelayScheduler` holds the process with expedited work until the relay
  is idle. A request's reply is also sent as a message of its own, because the
  service that owed the reply may be gone.
- **No watch, no cost.** `WearRelayRuntime` builds nothing unless Play services
  offers the Wearable API; periodic work exists only once a watch has sent
  something.

A change to what crosses the Data Layer is a contract change: make it in
`:core-wear-protocol`, for both apps, never as a private convention here.

### Loopback tests: both sides against each other

`app/src/test/.../wear/loopback/` runs the real `WatchCore` against the real
`WearRelay` over `LoopbackDataLayer`, an in-memory Data Layer that implements
both the watch's `PhoneLink` and the phone's `WearGateway`: messages and
requests with latency, timeouts and lost replies, DataItems in a replica per
node that sync when the two are connected, and the capability changes each app
listens for. One virtual clock drives both. Only what lies outside the two is
faked: the watch's microphone, voice and haptics, and the phone's `WatchAsker`,
`CaptureBackend`, `CaptureTranscriber`, `WatchNoteSaver` and notifier. The
phone side can be ended and rebuilt over the same storage, as a process death.

Every scenario asserts what both devices end up showing and holding, and that
no DataItem is left behind (`assertNothingLeft`). A change to either side of
the relay, or to the contract, runs these (`--module :app --tests
'dev.omnesis.android.wear.loopback.*'`); a behavior that involves both sides
gets its scenario here, not a pair of one-sided tests that each assume the
other.

## Conventions (carried from the repo)

- **Source encapsulation is sacred**: no source-specific branching/icons/colors/
  unit-nouns/deep-links in the client. Resolve everything from
  `/admin/source-descriptors` (the union across every online collector) via a
  single `SourceCatalog`. `SourceIcon.sfSymbol`
  is **iOS-only** — never map it to an Android drawable; resolve icons
  `imageDataUri → url → source-meta PNG → neutral fallback`.
- **Privacy**: never seed fixtures/previews from the user's corpus — invent fresh
  (`Maya Reeves`, `+1 (555) 010-0xxx`, `example.com`).
- **DTOs**: forward-compatible (`ignoreUnknownKeys`, sealed `Unknown` arms), hand-
  ported from the iOS `Codable` structs (the de-facto wire spec). Keep the gateway
  TS-type reference in a doc comment.
- **Logging**: tag `Omnesis:*`; structured one-liners.
