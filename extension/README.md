# Omnesis (Chrome extension)

The Manifest V3 extension that adds the web pages you read to your Omnesis
index. It pairs once with a gateway you run, then captures the readable text of
each HTTPS page you keep open long enough to count as a visit, and pushes it to
that gateway with a token that can add pages and nothing else. Stable setup is documented in `website/docs/setup.html` and data handling in
`website/browser-extension-privacy-policy.html`. Experimental page notes and Find
are documented only in `website/docs/experimental.html`; this file is for people
changing the code.

## Layout

```
public/            manifest.json, popup.html, options.html, ui.css, icons — copied into the build as-is
src/push/          the chrome-free push pipeline: durable queue, bounded transport, delivery verdicts,
                   pairing handshake, capture-policy client, document/visit builders, observability
src/capture/       the chrome-free capture engine: URL normalization, Markdown extraction, the dwell
                   state machine (lifecycle.ts), the tab→worker handoff queue, the policy cache
src/chrome/        the glue that runs in the browser: the service worker (background.ts), the content
                   script (content.ts), the popup and options controllers, storage keys, messages,
                   and the return of a sign-in to the portal (portal-content.ts, sign-in-*.ts)
src/safari/        the same capture code for Safari on iPhone and iPad: a background that reaches the
                   gateway only through the app (native-bridge.ts), the page entry, a small popup
public-safari/     the Safari build's manifest.json, popup.html and popup.css
scripts/           build.mjs (esbuild), build-safari.mjs (the iPhone app's Safari bundle),
                   package-store.mjs (store ZIP), test-manifest.mjs (E2E variant),
                   generate-icons.mjs / generate-store-assets.mjs, smoke-lifecycle.mjs (headed smoke)
store/             the Chrome Web Store listing, privacy declarations and generated assets
release-contract.json  what the store review is told: version, protocol, scopes, the gateway routes used
```

`src/push` and `src/capture` import nothing from `chrome.*`; they take `fetch`,
a durable key/value store and timers as parameters. That is what lets the same
code run under Node in the spawned-gateway E2E and byte for byte in the worker.

## Safari on iPhone and iPad

Safari runs web extensions on iOS only from inside an app, stops an extension's
background script within a minute of its last event, and trusts only
certificates the system trusts. `src/safari` therefore keeps the page script,
the capture lifecycle, the upload queue and the capture-settings client
unchanged and replaces the way out: `createNativeFetch` turns each request the
push client makes into a `runtime.sendNativeMessage` call naming a method and a
path. The app's extension handler holds the gateway address, a `write:web`
credential and the certificate pin, and refuses any request outside the list in
`native-contract.ts`. No token or gateway address is ever in the script or its
storage (`bundle.test.ts`).

The pairing is the app's. The background mirrors it into `storage.local` as a
web-only pairing record under a placeholder origin, which is what
`content-script.ts` already waits for, and drops the queue, the staged captures
and the settings copy when the app is unpaired or paired to another gateway.

Page screenshots follow the Chrome rules (`chrome/screenshot.ts`): the
background shoots the front tab with `tabs.captureVisibleTab`, scales and
encodes it with `OffscreenCanvas` or the background page's own canvas
(`safari/screenshot.ts`; Safari encodes no WebP, so it is JPEG), and queues it
as an ordinary `PUT /documents/preview` request behind its page. In both
browsers a shot missed because the tab was not in view waits per tab and is
tried again when the tab comes back into view (`chrome/screenshot-scheduler.ts`).

`npm --prefix extension run build:safari` writes the bundle to
`ios/Sources/OmnesisSafariExtension/Resources/`, where it is committed so an
Xcode build needs no Node toolchain. `bundle.test.ts` rebuilds it and fails when
the committed copy differs, so run the build after changing anything the Safari
entries import. `browser-safari-capture.e2e.test.ts` drives the background
against a real gateway with a stand-in for the app.

## How it works

- **Account sign-in.** Pairing codes are the primary connection path. For people with an invite-only
  Omnesis account, the options page opens Omnesis account sign-in with Google or a passkey,
  discovers the account’s gateways and requests approval on an existing device. The user compares
  the code on both devices, then names the Chrome profile and explicitly opts into capture on
  a separate setup screen before committing the pairing. Connection requests access only to the
  account and gateway hosts; broad HTTPS capture access is requested after consent. Closing or reloading Options cancels
  unfinished setup. Authentication state stays in that tab for the duration of setup.
- **Pairing.** Account approval produces a one-time code; the primary pairing form accepts one (`omnesis devices pair --kind browser`)
  against `POST /devices/pair` after reading `GET /health` and refusing a gateway older than the fixed capture-contract minimum (0.5.0). Experimental notes and Find use
  explicit capability discovery rather than product-minor comparisons. The gateway returns a `write:web` token, stored under its own key so the content
  script — which imports `pairing-record.ts` only — never sees it (`bundle-boundaries.test.ts`
  asserts the content bundle names neither the token key nor the legacy combined record). A retry
  after a timeout reuses a stored idempotency key, so the gateway replays the first redemption
  instead of finding the code spent.
- **Capture policy.** The capture settings live on the gateway: `GET /web-capture-policy` serves the
  shared pause, the excluded domains, the page-screenshot switch, the hosts other sources own, the
  built-in privacy rules and the pages the user deleted for good. `judgeCaptureUrl` also applies
  rules no gateway can switch off: the built-in mail, messaging and password-manager sites
  (`BUILT_IN_SKIP_DOMAINS`, in force before any collector announces owned domains) and the
  message pages of public sites (`BUILT_IN_SKIP_PAGES`), the default
  credential path segments, Cloudflare Access paths and token links, including in a fragment-routed
  path (`/#/settings/tokens`). The worker keeps a copy under `omnesis.capture.policy.v1`
  (15-minute TTL, refreshed on the drain alarm, on popup open and from each of its own edits) and
  captures nothing without one. Edits go through the worker to the gateway, so every paired browser
  shares them. The contract lives in `@omnesis/provider-web/capture-policy`.
- **A page's life.** The content script asks the worker `capture-eligibility` for its URL, applies
  the sensitive-field rule itself (password, one-time-code and card inputs, through open shadow
  roots: `capture/sensitive-fields.ts`), then runs `CaptureLifecycle`: five seconds of focused
  dwell, Defuddle + Turndown extraction of the rendered DOM as Markdown with credentials replaced
  by `[redacted]` (`@omnesis/provider-web/redact-secrets`; the gateway redacts every ingested web
  page and `page_visits` title again), a content hash, an emission the
  worker turns into one `POST /documents` (a `webpage` document keyed on the SHA-256 of the
  normalized URL) and one `POST /analytics/ingest` row (`page_visits`). Mutations re-extract after
  a debounce and re-push only when the text or title changed. The emission is staged in
  `chrome.storage.local` until the worker acknowledges it. This recovery outbox holds up to
  20 records; evicted recovery copies can still be handed off by their open tabs. Eviction counts
  remain available in diagnostic storage but do not trigger a popup warning or toolbar badge:
  they do not establish that an upload was lost. Current handoff failures and confirmed discarded
  uploads still surface in the popup and badge.
- **Page screenshots.** Off unless the shared policy's `screenshots.enabled` is on. Then, when a
  capture from a tab is queued, the worker (`chrome/screenshot.ts`) checks that tab is the active
  tab of a focused, unminimized window at exactly the frame address the capture was sent from,
  asks the page (`chrome/screenshot-check.ts`) to confirm within a second that it is still that
  capture and focused, and screens its DOM and open shadow roots with the text capture's
  sensitive-field detector, plus focused editable controls and modified input/textarea values.
  Detected fields or typing refuse the shot. Screening is best effort: closed shadow roots and
  embedded frame contents are not inspected, and the page can change between the check and shot.
  Screenshots are unredacted pixels and can contain sensitive information even when screening
  passes. The worker calls `chrome.tabs.captureVisibleTab`
  (Chrome allows it only with `<all_urls>` or an `activeTab` invocation, so the Options page and
  popup ask for the optional `<all_urls>` grant when screenshots are turned on in that browser,
  and a browser without it takes none), rechecks the tab, window and address
  afterwards and drops the shot if they changed, then scales it to at most 1280 px on its
  longest side and encodes WebP at 0.7 (JPEG where WebP is unavailable) with `OffscreenCanvas`
  (`capture/screenshot.ts`), skipping it above 512 KB. It goes through the same durable queue as a
  `preview` item to `PUT /documents/preview`, always behind its page's document; a refusal drops it
  quietly, a server error retries that shot alone a few times without holding pages back, and it
  is the first thing evicted when the queue's byte budget fills.
  `omnesis.push.previewLedger.v1` remembers which page text each uploaded shot was taken of, so a
  page is shot again only when its content hash changes. Captures recovered from a tab's outbox
  get no shot.
- **The worker.** MV3 workers are evicted within seconds of idling, so `background.ts` holds no
  authoritative state: every wake rebuilds the push client from the durable queue and config, and
  `chrome.alarms` drives the drain cadence. One request per pass, exponential backoff with
  `Retry-After`, 401/403 retained for re-pair, a `rejected` verdict (source paused or removed)
  kept as a probe, a `suppressed` verdict (page deleted for good) dropped without counting as
  synced. The popup and the toolbar badge render one composed status (`status.ts`) so they never
  disagree.

- **The gateway's addresses.** `gatewayUrl` in the pairing never changes: it names the pairing
  wherever data is keyed by it, and every service builds its requests on it.
  `chrome/gateway-route.ts` is the one place that sends them to another address of the same
  gateway. It asks for those with `GET /web-capture-policy?addresses=1`, learns them from nowhere
  else, never from a page or a message, and keeps them with the address in use under `omnesis.gateway.route.v1`. Only a request
  that gets no connection moves to another address; an HTTP answer stands, whatever its status, but
  for a 404 from a name that no longer serves the gateway. Before the token goes to an address other
  than the paired one, and every ten minutes while it is used, `chrome/gateway-proof.ts` has it
  prove that it is the paired gateway: `POST /devices/gateway-proof` answers a random nonce with an
  HMAC keyed by the hash of this browser's token, and neither is sent. A name that now belongs to
  another server gets nothing. A server that holds a trusted certificate for the name and passes
  the question on to the real gateway is not detected. A gateway without the route proves nothing,
  so only the paired address is used, as before. An address the gateway no longer lists stays a
  fallback for a day, since the gateway lists only the ways it sees working. Every host ever listed stays excluded from
  capture until the browser is unpaired. The Safari build has none of it: the app picks the address.
- **Sign-ins that end on `localhost`.** See the next section.

## Bringing a sign-in back to the portal

Some providers end a sign-in by sending the browser to `http://localhost:<port>/…`, which only
answers on the collector's own computer. On any other one the tab fails to load, with the answer
in its address. While the gateway's portal says it is waiting for such a sign-in, the extension
hands it that address and turns the failed tab into `sign-in.html`, which says how it ended.

`chrome/portal-bridge.ts` runs in the portal of the paired gateway and nowhere else: it is
registered for `/portal/*` at each address the gateway lists when the browser is paired and removed
when it is unpaired.
It speaks with the page by `window.postMessage`, always to the page's exact origin, and both sides
check `event.source` and `event.origin`. Every message carries `source: "omnesis-sign-in"` and the
`id` the portal chose for that sign-in (at most 128 characters).

| From      | Message                                          | Meaning                                                                                |
| --------- | ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| portal    | `hello`                                          | Is an extension paired with this gateway here?                                         |
| extension | `ready`, `version: 1`                            | Yes. No answer means no; the portal waits 1.5 s and goes on without it.                |
| portal    | `expect`, `url`                                  | The sign-in page about to open. Wait for `expecting` before opening it.                |
| extension | `expecting`                                      | Watching. No answer when the address does not end on `localhost` with a `state`.       |
| extension | `returned`, `address`                            | The address the browser could not open, sent once.                                     |
| portal    | `finished`, `outcome: done \| refused \| failed` | How it ended, which the tab then shows. Also sent when it ended without the extension. |
| portal    | `cancel`                                         | The portal no longer waits.                                                            |

A portal says `hello` again for each sign-in: the extension can be paired or unpaired while the
page is open. The portal's half is `packages/gateway/portal/js/lib/sign-in-bridge.js`.

`chrome/sign-in-background.ts` holds the sign-ins in `chrome.storage.session`, because the worker
is stopped while the person is at the provider. That storage is in memory and closed to content
scripts. A sign-in is kept for at most fifteen minutes; its address and `state` are dropped as
soon as the portal has the answer, and nothing about it is logged.

`webNavigation.onErrorOccurred`, filtered by Chrome to `http://` pages on `localhost`, `127.0.0.1`
and `[::1]`, tells the worker of a page that did not load. It never hears of one that did, so a
local development server is not seen at all. A failed page is compared with the waiting sign-ins
by `readReturnAddress` (host, port, path and `state`) and otherwise forgotten. The permission adds
no warning of its own: Chrome shows the one `tabs` already carries.

What it does not do:

- It answers only at the address the browser is paired with and the others the gateway lists. In a
  portal opened at any other address, such as an IP address, it is silent.
- With no portal to take the address (closed, reloaded, or replaced by the sign-in itself), the
  failed page stays as it is, for the person to copy.
- The Safari build has none of it; on iPhone the app itself brings sign-ins back.

## Working on it

```
npm --prefix extension run build              # → extension/dist/, load unpacked at chrome://extensions
npx vitest run extension                       # unit suite (linkedom for DOM, fake chrome for the worker)
npx tsc --build extension && npx tsc -p extension/tsconfig.tests.json --noEmit
npm run test:e2e -- packages/collector/src/e2e/browser-capture.e2e.test.ts     # push module under Node vs a real gateway
npm run test:e2e -- packages/collector/src/e2e/browser-extension.e2e.test.ts   # the built extension in headless Chromium
npm run test:e2e -- packages/collector/src/e2e/browser-sign-in-return.e2e.test.ts  # a sign-in brought back to the portal
npm run test:e2e -- packages/collector/src/e2e/browser-addresses.e2e.test.ts   # moving between a gateway's addresses
```

The headless suite builds with `OMNESIS_EXTENSION_TEST_BUILD=1`, which applies
`scripts/test-manifest.mjs`: the wildcard HTTPS host permission is granted at
install time (no automation can click Chrome's permission dialog) and the
extension id is pinned. The store ZIP is asserted never to carry that variant.
Chromium runs with `--ignore-certificate-errors` because a worker's `fetch`
cannot click through the spawned gateway's self-signed certificate — the real
extension gets no such concession, which is why the docs require a trusted
certificate.

`chrome.storage.local` keys are an on-disk contract with installed browsers;
`src/storage-keys.test.ts` pins every literal. Renaming one needs a worker-start
migration in the same commit.

On an extension update, capture recovery waits for pairing migration and verification of the
existing HTTPS grant before reattaching capture to already-open eligible main frames. Pairing,
settings and queued uploads remain in place. Incognito, discarded and non-HTTPS tabs are skipped;
one tab refusing injection does not prevent recovery in the others. An isolated-world bootstrap
marker keeps one live capture controller when registration and recovery inject the same document.

The Notes and Find workers require `GET /health` reporting both a compatible feature capability and
`experimental: true`. They persist this verification
separately from older capability caches. Previously verified notes may still be
queued during a network outage; an explicit disabled experimental flag hides
both features, stops delivery and preserves drafts and unsent notes. Native
panel entrypoints revalidate before exposing either composer or search results.

## Releasing

`docs/releasing.md` § "Chrome Web Store artifact" is the recipe. In short:
record `origin/main` once before qualification, then pass it as
`OMNESIS_EXTENSION_RELEASE_COMMIT` to
`npm --prefix extension run package:store:release`. On a clean checkout at that recorded commit it writes
`extension/artifacts/omnesis-browser-capture-<version>.zip`
with a `SOURCE.txt` naming the exact commit; `release-contract.json` must agree
with `manifest.json` and `package.json` (`store-release.test.ts` checks all of
it, including that every gateway route the extension uses is declared and that
`store/assets/` was generated from the current options page and stylesheet).

The package carries no fixed `key`, so a store install has a different extension
id from an unpacked build of the same source and starts with no pairing. The two
therefore coexist in one browser, each pairing on its own; unpair the unpacked
build before relying on the store one, or both capture the same pages. Say so on
the setup page when the store listing goes live.

## Tell Omnesis

This feature is unstable and requires `OMNESIS_EXPERIMENTAL=1` on the gateway. On compatible gateways, an already paired browser automatically receives a separate note credential. Existing page-capture pairing stays unchanged. Older gateways continue capturing pages without offering notes.

Use **Alt + Shift + N** (**Control + Command + T** on macOS), the popup's **Tell Omnesis** icon, or the page/selection context menu. The native side panel fixes the page context for the note and includes any selected text. **Ctrl/Cmd + Enter** saves; Enter inserts a newline. Written drafts survive closing the panel and retain their original page when switching tabs. An untouched empty draft follows the page where you next invoke Tell Omnesis. Unsent notes survive browser restarts and retry with stable IDs. A full 100-note queue refuses new saves and keeps the draft. Gateway-rejected notes can be reopened for editing. Chrome lets users change the shortcut at `chrome://extensions/shortcuts`.

## Find

Find is unstable and requires `OMNESIS_EXPERIMENTAL=1` on the gateway. An already paired browser enables Find automatically on compatible gateways. This stores a separate `read` credential; capture stays on `write:web`, note creation stays on `notes:create`, and saved-note editing uses `notes:update`. The read credential allows ordinary search across all indexed sources. The extension filters results for browser-openable HTTP(S) source links; that display filter is not an authorization restriction. Gateways without Find support keep capturing pages and do not offer Find.

Find is entered through **om + Space/Tab** in Chrome's address bar. Suggestions open source links in the current tab. Submitting a query opens full-page Find in a new active tab with keyboard focus. Results show titles, matching snippets, favicons and source links. Clicking a result or pressing Enter navigates that same Find tab. Ctrl/Cmd + Enter opens a result in another tab; native link actions also remain available. Query and result state are retained locally. Each search has an id that its Find page records in its URL (`run`). Going Back to a Find page, or reloading it, shows that search's saved results instead of searching again. The worker keeps the current search and the five before it, and erases them with the rest of the Find cache when access is revoked or the browser unpairs. A Find page whose search is no longer kept asks before searching again.

Chrome grants tab and favicon access at installation or upgrade. Find can indicate source links already open in another tab, using local comparisons that do not upload the tab list. Icons use Chrome's local favicon service; missing icons use a fallback. Browser-history access is not requested. The configured decision model chooses direct index retrieval or read-only agent search. Without an enabled decision model, Find uses the index. Full-page Find shows streamed agent text and the same ephemeral tool-card components used by the portal; the agent emits grounded destinations through a structured result tool. Each query is a fresh task, with no timeline or follow-up conversation.

The popup's Tell Omnesis icon shows its configured shortcut. Escape closes the note pane. Durably accepting a note (including offline queuing) or updating a saved note closes it; failed saves keep the text. Tell Omnesis lists notes associated with the current page through the gateway graph. Selecting a saved note opens an editor, using a separate `notes:update` credential and revision checks to prevent overwriting concurrent edits. Browser note edits retain the original page and selected passage. **New note** returns to the creation draft. Editing requires no additional Chrome permission.

Chrome may keep previously assigned shortcuts after an extension upgrade or reload. Change them at `chrome://extensions/shortcuts`; popup icon tooltips show the active bindings.

Chrome's address bar accepts **om + Space/Tab**, then a query. Search-pipeline suggestions are bounded and debounced, stay in memory for that input session, and do not invoke the decision model or agent. Select a suggestion to navigate the current tab to its source link; submit the query itself to open Find in a new active tab with the ordinary decision gate and SSE stream. Suggestions require the gateway's `browserFindSuggest` capability and experimental mode. Gateways that support Find without suggestions retain query submission. Chrome registers the keyword through the manifest; an unavailable gateway leaves it inactive for private search. Text outside keyword mode is never forwarded.

On compatible experimental gateways, `om /search your query` forces direct index retrieval and `om /agent your query` forces agent research, bypassing the routing judgement. Plain `om your query` uses automatic routing. Forced agent research still requires an enabled decision model. Older gateways report unsupported explicit modes; they do not silently change the requested mode. Suggestions always use the index.

Routing commands are removed from the displayed query; the selected mode is retained separately when editing or resubmitting. Find is a standalone task: the agent cannot ask follow-up questions. Opening Tell Omnesis with a selected passage immediately focuses the composer, and saving dismisses the note pane.

Each submitted Find query requests up to 30 results in one pass. Arrow keys navigate the visible cards from the query field or elsewhere on the page.
