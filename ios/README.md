# Omnesis iOS

Native iOS companion for Omnesis. It searches and manages a paired gateway and securely sends user-enabled phone-source data to that gateway over HTTPS.

- Source layout: see "Layout" below; canonical reference is the code in `Sources/Omnesis/AppleHealth/` and the iOS section in [`../CLAUDE.md`](../CLAUDE.md).
- Privacy policy: [omnesis.dev/mobile-privacy-policy](https://omnesis.dev/mobile-privacy-policy)
- App Store metadata drafts: [`APP_STORE_METADATA.md`](APP_STORE_METADATA.md)

## Layout

```
ios/
├── Package.swift                    # plain SwiftPM library (testable with `swift test`)
├── Info.plist                       # iOS app bundle info
├── Omnesis.entitlements             # HealthKit + Keychain capabilities
├── Sources/Omnesis/
│   ├── App.swift                    # @main scene + AppStore (iOS-only, gated by #if canImport(UIKit))
│   ├── Pairing/                     # PairingPayload, PairingService, Keychain
│   ├── Transport/                   # GatewayClient, AnalyticsSchema, JSONValue
│   ├── Collector/                   # CollectorCore, OfflineBuffer, CursorStore, Uploader, BackgroundTaskCoordinator
│   ├── AppleHealth/                 # TypeCatalog, Schemas, HealthKitClient, SampleReader,
│   │                                #   AppleHealthSource, BackgroundDelivery, HealthSettings
│   ├── UI/                          # Onboarding, Pairing, HealthKitPermissions, Status, Settings
│   └── Diagnostics/                 # AppLog (os.Logger wrapper)
├── Tests/OmnesisTests/              # XCTest suite — non-UI logic only
└── Resources/
    └── Assets.xcassets/             # AppIcon + AccentColor
```

## Package.swift — why a library target, not an iOS app

The `.iOSApplication(...)` product from `AppleProductTypes` is an Xcode-only API; plain `swift build` on the command line can't import it. That prevents CI from running tests without Xcode and complicates local verification.

Instead, this package declares a plain **library** target that compiles on macOS and iOS:

- Non-UI code (Pairing, Transport, Diagnostics) is platform-agnostic Swift. `swift test` runs it on the macOS host — no simulator needed.
- SwiftUI views and AVFoundation-backed QR scanning are guarded by `#if canImport(UIKit) && canImport(SwiftUI)`, so they compile in Xcode on iOS and are skipped on macOS.
- The iOS app's `@main` entry point (`OmnesisApp`) lives in `App.swift`, also behind the `UIKit` gate.

Use the generated `Omnesis.xcodeproj` to build the iOS app. Opening the Swift package alone builds the library and tests, not the signed app and its embedded targets.

Simulator app targets use arm64 consistently across apps, hosted tests and embedded
targets. Physical-device architectures retain Xcode's defaults; platform-independent
SwiftPM logic tests remain separate from the simulator lane.

## Real-time calling

Both Omnesis and Omnesis Demo use Apple's `AVAudioEngine` and
`URLSessionWebSocketTask` for real-time calling, with no bundled WebRTC or
third-party encryption. The phone sends mono PCM16 audio at 24 kHz to its paired
gateway, which owns the speech provider connection and canonical agent conversation.
Audio remains in memory. Capture uses Apple's voice processing; bounded input and
playback queues interrupt the call rather than accumulate stale audio.

Start the gateway with experimental mode, enable **Real-time calling** in
**Settings → Omnesis Lab**, then assign a **Speech-to-speech** model in
**Settings → Models**. Experimental mode alone never enables calling. The call
button appears only when the Lab opt-in and a compatible gateway capability are
present. Turning the opt-in off hides the model card and ends active calls.

## Task widgets

The production app embeds Home Screen and Lock Screen Tasks widgets (iOS 17+).
The shared implementation lives in `Sources/Omnesis/Tasks/Widgets/`; only
`TaskWidgetAppBridge.swift` belongs exclusively to the app. Widget previews and
`TaskWidgetSnapshotTests` cover the supported families and error states.

The app publishes its current gateway credential and TLS policy into a dedicated
`.task-widgets` Keychain access group. Both bundles must have that entitlement in
their provisioning profiles. The credential retains the paired device's authority
(the gateway's Tasks API requires admin scope); the extension cannot read the app's
primary pairing or notification Keychain groups. Credentials and compact task
snapshots are device-only, and changing or removing the pairing invalidates cached
content. Requests preserve HTTPS system trust or the pairing's certificate pin.
The demo app does not publish credentials to the production widgets.

## Share sheet

The production app embeds `OmnesisShareExtension`. Open Omnesis after pairing,
then choose Omnesis in another app’s system Share sheet. If the action is
hidden, use More → Edit. Only the content supplied by the sending app is
available. Review items, add a reason and choose link enrichment and file
retention before saving. Screenshots and standard images are normalized on
the phone and discarded by the gateway after OCR. Readable QR codes are
saved automatically as text and never opened. Camera RAW files, movie
files and arbitrary archives are unsupported. A shared web link can still
point to a recording. Add a photo, source link or quotation with the plus
button. Audio transcription requires the gateway’s dictation model.

In Settings → Share sheet, check delivery, retry
queued items or change the default link behavior. Links default to Full
content. Choose Metadata or Link only to limit what the gateway fetches.
Saving a changed choice remembers it for the site. In Notes, tap each
attachment to open its document, or use View original for retained files.
Open a link’s menu to refresh saved content.

The extension and app share a protected App Group for queued multipart files,
excluded from backups. The gateway credential is device-only, in a dedicated
Keychain group. Like the Tasks widget, the signed extension has paired device
authority because the share API requires admin access. It uses the same TLS
trust policy. Each share binds to its original origin and device before
loading. The extension attempts a file-backed upload while active. Failed
transfers retry at app launch, on foreground and opportunistically during
background refresh. An acknowledged upload loses its local body. Receipts
and unacknowledged captures expire after seven days and are removed the next
time the queue is reconciled. A lost reply triggers a retry with the same ID.
The Demo app appears as **Omnesis Demo** in the share sheet and uses its own
pairing, preferences and queue. It can pair with an ordinary HTTPS gateway
with admin access. The two apps cannot read each other’s staged shares.

## Safari capture

The production app embeds a Safari Web Extension (`OmnesisSafariExtension`) that
saves the pages read in Safari to the gateway's Web Pages source. Its JavaScript
is the browser extension's capture code, built by `npm --prefix extension run
build:safari` into `Sources/OmnesisSafariExtension/Resources/` and committed, so an
Xcode build needs no Node toolchain; `extension/src/safari/bundle.test.ts` fails
when the committed copy is stale.

The script holds no gateway address and no credential. It names a request and
`SafariWebExtensionHandler` decides whether to send it: `SafariBridge` allows only
the capture uploads and the capture settings (`SafariBridgeRequest`), to the
paired gateway, with the pairing's own trust rule. The app mints a `write:web`
token for its device (`SafariCaptureCredentialProvisioner`) and publishes it in a
dedicated `.safari` Keychain access group, which both bundles must have in their
provisioning profiles; the extension cannot read the app's primary pairing. The
demo app carries no Safari extension and publishes no web-capture credential.

Safari runs the extension only after the person allows it in Safari's settings
and on the websites it may read, so capture can only be checked end to end in
Safari on a simulator or device.

## Running tests locally

Tests cover pairing codec, Keychain-backed service, and HTTP client with a mock `URLSessionLike`:

```bash
cd ios
swift test
```

No Xcode or simulator needed — XCTest runs on the host.

## Building / running the app in Xcode

```bash
cd ios && xcodegen generate && open Omnesis.xcodeproj
```

### Independent device build

Cloning the source does not grant signing rights to the official `dev.omnesis.ios` App ID. If your Apple team is not authorized for it, register your own base identifier under your team and use the ignored local override. An authorized official-team developer can keep the default identity and set only their team. A simulator build does not need your Apple team or a provisioning profile; a physical phone build does.

1. Join the Apple Developer Program for physical-device capabilities. In Certificates, Identifiers & Profiles, create an explicit App ID for your base identifier (for example, `com.example.myomnesis`). Prepare matching identifiers for the app's embedded notification service (`.notification-service`), widgets (`.widgets`), Safari extension (`.safari-extension`), Share extension (`.share-extension`), Watch app (`.watchkitapp`) and Watch complications (`.watchkitapp.widgets`). The optional demo app and Share extension need separate App IDs (`.demo` and `.demo.share-extension`), Keychain sharing for `<base>.demo.share` and the App Group `group.<base>.demo.share`. Enable the capabilities each target requests in Xcode: the phone app needs HealthKit, Push Notifications, Time Sensitive Notifications and Associated Domains; the demo needs HealthKit, Push Notifications and Associated Domains. The notification service must share the app's Keychain access group. The task widget extension shares a dedicated device-only Keychain group (`.task-widgets`) with the phone app for its gateway credential and task snapshots; enable that group on both identifiers. The Safari extension likewise shares a dedicated device-only Keychain group (`.safari`) with the phone app for its web-capture credential. The Share extension and app need the dedicated Keychain group `<base>.share` and the App Group `group.<base>.share`. The Watch and Watch complications targets do not hold pairing credentials. Apple may require capability or provisioning changes in the Developer portal before Xcode can sign these targets.
2. Copy `Local.xcconfig.example` to `Local.xcconfig` and set `OMNESIS_BUNDLE_ID` to the base identifier and `DEVELOPMENT_TEAM` to your 10-character Team ID (shown in Apple Developer account membership details). `Local.xcconfig` is ignored by Git. The tracked `Config.xcconfig` supplies the official default, then includes your local file so your override wins. The generated app, demo, embedded extensions, Watch companion reference and Keychain groups derive from the same base. Do not edit tracked identifiers to personalize a build.
3. Run `xcodegen generate` from `ios/` and open `Omnesis.xcodeproj`. Select the `Omnesis` scheme and your connected iPhone. In Signing & Capabilities, confirm every target uses your team and the expected identifier. For a local Debug build, use automatic signing and let Xcode create development provisioning profiles; sign in to your Apple account in Xcode if prompted. If you just enabled a capability, refresh or regenerate the affected profile and build again. Run with ⌘R to install. The Release configuration carries official distribution profile names, so an independent distribution archive requires your own profiles and export configuration.
4. Pair the installed app with your gateway using `omnesis devices pair --kind ios`. Grant notification permission when prompted. The app obtains and registers its APNs device token automatically; do not copy a carrier token by hand.

Keep `Local.xcconfig`, Apple keys, provisioning profiles and signing credentials outside Git. Before opening a PR, inspect `git status` and the diff to ensure it contains no local signing values or changes to the official defaults. The same tracked project remains usable by authorized official-team builders.

If a custom build and the official app coexist on one phone, both currently register the `omnesis://` URL scheme. iOS may open either app for links using that scheme; select the intended app directly when pairing or testing it.

### Background notifications for a custom identity

Installing over USB does not decide whether the hosted relay can serve an app. The relay supports explicit official app identities: an official-identity build signed by an authorized team may be eligible, subject to relay consent, APNs registration and the build's APNs environment. An independently registered identity normally needs direct APNs credentials on its paired gateway. A foreground socket notification only proves the live connection; it does not prove background APNs delivery.

For direct delivery, create an APNs `.p8` authentication key for your Apple team and have its Key ID, Team ID and the app's **actual** bundle identifier ready. `omnesis push setup` also asks for a separate App Store Connect API `.p8` key, Key ID and issuer ID with Certificates, Identifiers & Profiles access to verify or enable Push Notifications on that App ID. That management key is used by setup, not on each push. Choose **sandbox** for a normal Xcode development build and **production** for distribution; the gateway configuration must match the signed app's provisioning environment. Refresh the provisioning profile and rebuild if push was newly enabled.

Run `omnesis push setup` and select iOS, then check `omnesis push status` and send `omnesis push test --device <name-or-id>` after the phone is paired and notification permission is granted. The wizard sends the APNs key's filesystem path to the gateway, which reads and imports it into its managed configuration directory. The simplest arrangement is running the CLI on the gateway host with the key at a path the gateway process can read. If the CLI runs remotely or the gateway is containerized, place the key in a gateway-visible path first; a path on your laptop is not uploaded automatically. The existing config write hot-swaps the gateway's APNs client, so no restart is needed. A carrier wake still requires the phone to reach its gateway to fetch private notification content.

See the maintained [Notifications guide](https://omnesis.dev/docs/notifications#setup) for the direct setup workflow and [status and repair](https://omnesis.dev/docs/notifications#status) for diagnosis. Keep the Apple keys and managed gateway credential out of the repository.

## Pairing flow

1. On your Mac: `npm run gateway`, `npm run collector`, `npm run cli -- devices pair` (pick kind `ios`).
2. A QR code containing the gateway URL, a short-lived pairing code, and its TLS trust policy
   renders in the terminal. An exact public HTTPS origin configured on the gateway uses normal
   system certificate and hostname verification, so certificate renewal is transparent. Private
   and self-signed origins remain protected by a leaf fingerprint.
3. Open Omnesis on the iPhone or iPad → "Pair with Mac" → scan. The app exchanges
   the short-lived code for this device's own token.
4. The app stores its URL, token, and device identity in the device-only Keychain. Pair each physical
   iPhone or iPad separately; credentials do not sync through iCloud or device restore.
5. Status screen probes `GET /health` to confirm the connection.

Falls back to "Paste JSON" for simulators without a physical camera.

## App flow

1. **OnboardingView** — explainer and single "Pair with Mac" CTA.
2. **PairingView** — camera QR scanner (with "Paste JSON" fallback for simulators). Persists `(url, token, accountId, gatewayName)` into Keychain.
3. **HomeView** — paired users land in the app, where phone setup offers Apple Health, Places, Photos, Movement and notifications, each with its own page before iOS asks for access. Every source starts off, and each can be turned on or off later from Settings.
4. **SettingsView** — edit the gateway URL and open a source from the compact Sources list to manage its settings, read what is sent, and see how it works. Apple Health, Movement, Places, and Photos keep their enable controls on these pages; Safari explains its extension permissions and offers passkey confirmation when required. Detected permission loss appears globally and links to a source-permission repair screen.

iOS does not reveal whether individual HealthKit read permissions were denied, so an empty Health query is never treated as proof of revocation. Users can re-run the Health permission prompt from Settings. Apple Health, Activity Segments, and Photos report Background App Refresh health separately from source authorization. Photos deletion reconciliation runs only from a complete Full Access snapshot; Limited or denied access never makes inaccessible assets look deleted. Notification deliveries remain unconfirmed at the gateway when current iOS settings cannot visibly present them, so restoring notification access can retry the leased delivery.

Per-category toggles persist via `HealthSettings` (UserDefaults-backed). Disabled categories are filtered out of the `AppleHealthSource` catalog rotation on the fly — no re-pair needed.

## Signing in with the cloud account

The pairing screen lists three ways to pair in one menu: scanning the gateway's
QR code, entering a code manually, and **Sign in with cloud account**, which every
build offers. Signing in opens a second screen with Apple, Google and passkey sign-in.
The production app needs Sign in with Apple enabled on its App ID and provisioning
profile. Group its Services ID with that App ID so web and iPhone sign-ins identify
the same person. The relay and gateway must accept the app bundle ID as a native
audience. The system sheet requests no name or email. The demo omits Apple sign-in. QR and manual pairing work without an account.

`Config.xcconfig` carries the official app's public sign-in identifiers: the relay
(`OMNESIS_CLOUD_RELAY_URL`), the iOS Google OAuth client (`OMNESIS_GOOGLE_CLIENT_ID`)
and its callback scheme (`OMNESIS_GOOGLE_CALLBACK_SCHEME`, the reversed client ID),
and the passkey domain (`OMNESIS_CLOUD_RELAY_RP_ID`). The app's Info.plist registers
the callback scheme and explains local network use, and its entitlements carry
`webcredentials:` for the passkey domain, so the app's provisioning profile needs the
Associated Domains capability. Client secrets do not belong in the app.

A build under another identity overrides these in the ignored `Local.xcconfig`:

```xcconfig
OMNESIS_GOOGLE_CLIENT_ID = fictional-ios.apps.googleusercontent.com
OMNESIS_GOOGLE_CALLBACK_SCHEME = com.googleusercontent.apps.fictional-ios
OMNESIS_CLOUD_RELAY_URL = https:/$()/relay.example.test
OMNESIS_CLOUD_RELAY_RP_ID = relay.example.test
```

Use an **iOS** OAuth client registered for the app's bundle identifier; the `$()`
spelling prevents xcconfig from interpreting the URL's slashes as a comment. The
gateway and relay must allow the iOS client ID, and passkeys work only when the
relay's domain lists the app's team and bundle identifier in its
`apple-app-site-association` file.

The system browser uses PKCE, state and a request-bound nonce. The app verifies
Google's signature directly, discovers an untrusted gateway candidate, and shows
a code computed locally from that certificate and the private pairing challenge.
Compare every group on the gateway's **local** portal or trusted terminal before
approving. A portal opened through an operator-controlled public hostname is not
an independent trust anchor against that operator. Google sign-in does not grant
device access; approval and local code comparison are both required.

The resulting pairing retains a separate SHA-256 pin of the gateway's complete
DER SubjectPublicKeyInfo across HTTP, WebSocket, notification and widget
requests. The initial certificate comparison authenticates that key. Strict
transport checks the current certificate's validity and canonical hostname,
accepts certificate renewal with the same key, and never upgrades to generic
public certificate trust. A changed gateway key requires a fresh trusted pairing.
On the direct home-network path only, a certificate that carries the pinned key
is still accepted after it expired: a gateway whose remote access is off keeps
serving its last certificate and cannot renew it, and the pinned key is what
authenticates it. Connections through the relay always require a current one.
Existing exact certificate pins retain their original behavior and are not
silently reinterpreted as public-key pins.

Settings lists **Omnesis account** when the paired gateway
offers one (`GET /admin/cloud-relay` answers; a 404 keeps the row away). The
screen mirrors the portal's page of that name: connect the gateway by signing
in, manage the account or disconnect the gateway from it, the remote address
with its on/off switch, and the choice for new devices. Anything wrong is said
in one box whose **Copy details** button copies a plain-text block without
secrets. Custom
addresses, certificate directories, invitation files and linking an already
registered gateway to an account stay in the portal.
