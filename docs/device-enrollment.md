# Sign-in device enrollment

A new device joins a gateway when its owner signs in. The gateway verifies the
sign-in itself; the relay only carries bytes. `packages/cloud-relay/src/device-enrollment.ts`
is the wire contract and its test file holds the cross-platform vectors.

Rules that must survive every change:

- A compromised relay must not be able to connect a device of its own. Nothing the
  relay serves, lists, signs or relays can make a sign-in trusted, change the
  enrollment policy or approve a device. The relay can make a gateway stricter,
  never looser.
- Only a sign-in the owner **confirmed on this gateway** (`confirmedSignIns`) joins
  without a person, and only when it was made where no relay page could have made
  it: a `gateway-passkey` assertion on the gateway's own origin, a passkey assertion
  from the official Android app (its compiled `android:apk-key-hash:` origin), or a
  Google token an official app client presented (`azp`). A confirmation comes only
  from such a ceremony: confirming a passkey on the gateway's page, or a person
  approving a held request made that way.
- Every sign-in made on a page the relay serves (the account page, the desktop and
  CLI sign-in, the portal handoff, linking and signup), and every Google token a web
  client requested, is held for a person with a comparison code, whoever's sign-in
  it is and whatever pins the gateway holds. Approving it confirms nothing.
- What the relay's evidence pins (`trustedSignIns`: the link page's sign-in,
  endorsed and countersigned sign-ins) is only a suggestion the owner sees; it never
  makes a sign-in trusted.
- A linked gateway joins confirmed sign-ins automatically unless its owner switched
  to `ask`. Only a local owner action writes that choice.
- Anything unverifiable falls back to a held request with a comparison code. It
  never dead-ends.
- A relay-signed attestation (`account-enrollment-proof.ts`) can only admit a held
  request. It can never join a device.
- The relay also chooses which gateway a new device is sent to, so a device joins by
  itself only a gateway it can recognise without the relay. The iOS and Android apps
  ask any other gateway to hold the request (`requireApproval`) and wait for a person
  to compare the code (see "Which gateway a new device trusts").

## Device key

Each install keeps one P-256 key `K`. Public keys travel as base64url DER SPKI;
signatures as base64url DER, or IEEE P1363 from WebCrypto.

| Client         | Storage                                                                        |
| -------------- | ------------------------------------------------------------------------------ |
| iOS            | Secure Enclave when available, this-device-only Keychain otherwise             |
| Android        | Android Keystore, StrongBox when present                                       |
| Portal         | Non-extractable WebCrypto key in IndexedDB; see the account page handoff below |
| CLI, collector | Mode `0600` file beside the device bundle                                      |

## Enrollment

1. The device loads `K`, then computes `nonce = enrollmentNonce(requestId, kind, name, secret, K.public)`.
2. Sign-in commits to `nonce`:
   - Google: the token's `nonce` claim is `googleProofNonce(salt, nonce)`.
   - Passkey: the WebAuthn challenge is `passkeyProofChallenge(salt, issuedAt, nonce)`.
   - The relay chooses `salt` and `issuedAt`; the device recomputes the value and refuses a mismatch before prompting.
3. The relay lists gateways and proposes a certificate. With one gateway the device skips the chooser.
4. The device opens TLS pinned to the proposed certificate and calls `POST /devices/account/challenge`, receiving a one-use `challenge` (two minutes). The challenge is also the gateway's commitment to its part of the comparison code (see Comparison code).
5. The device signs `enrollmentSignatureTranscript(requestId, kind, name, SPKI hash of the proposed cert, challenge, K.public)`.
6. The device calls `POST /devices/account/request`:

```json
{
  "requestId": "…",
  "kind": "ios",
  "name": "iPhone",
  "secret": "…",
  "identityToken": "relay attestation",
  "deviceKey": { "publicKey": "…", "challenge": "…", "signature": "…" },
  "proof": { "type": "google", "idToken": "…", "salt": "…" },
  "requireApproval": false
}
```

The response is `{ status, verificationCode, codeNonce, expiresAt, pairingCode? }`:
`status` is `approved` with a `pairingCode` when the device joined, or `pending`
for a held request. `POST /devices/account/poll` (`{ requestId, secret }`)
returns the same shape. The rest of the flow, including `POST /devices/pair`, is
unchanged.

### A computer that also collects

A desktop app that will collect from its computer needs two devices on the gateway:
the app (`cli`) and the collector, each with its own key and token. A gateway that
can admit both at once says `companion: true` in its `/devices/account/challenge`
response, and the app's request then carries the collector:

```json
{
  "kind": "cli",
  "companion": { "name": "…", "publicKey": "…", "signature": "…", "endorsement": "…" }
}
```

Both keys sign `companionEnrollmentTranscript(requestId, SPKI hash of the proposed
cert, challenge, K.public, companion name, companion public key)`: `signature` is the
collector's, which proves it holds its key, and `endorsement` is the app's, which
proves the app brought it. One missing or wrong refuses the whole request.

A request with a companion is always held for a person, whatever the policy and the
sign-in: a sign-in commits to one device key, so only the approval covers the second.
The request lists `companion: { kind, name }`, and every approval screen says that
approving also lets the computer collect. The comparison code covers the challenge
and the app's key as always; the endorsement ties the collector to that key.
The approver answers with `companion: true` in `/admin/cloud-pairing/decision` (or in
the passkey approval) when it showed that. Once approved, the poll response carries
`pairingCode` for the app and `companionPairingCode` for the collector, and each device pairs, is listed and is
revoked on its own.

A gateway that does not say `companion: true` refuses unknown fields, so the app
never sends it one: it joins alone, and the collector signs in and is approved by
itself. An approver from before companions shows the request as the app's alone and
does not send `companion: true`, so its approval lets in the app alone, and the
collector signs in and is approved by itself as well. A gateway refuses fields it does
not know, so an approver sends the field only for a request that lists a companion.

A desktop app also signs in once to find the owner's gateways. That sign-in already
commits to the app's request, so the app uses it to join the gateway the owner
picks, unless it is about to end.

A device sets `requireApproval` when it cannot tell, without the relay, that the
gateway is the owner's, so a person's comparison takes the place of that check.
The iOS and Android apps set it for every gateway except one whose key they already
pin and whose certificate passes the public checks (see "Which gateway a new device
trusts"). The CLI and collector always set it and require the code from an
independently trusted gateway terminal or paired device before redeeming approval.

### Which gateway a new device trusts

The relay lists the gateways a sign-in can join and proposes each one's certificate.
A hacked relay can list a gateway of its own as "your gateway": under any name with a
valid, logged certificate, including a different hostname outside the relay’s
domain. That
gateway would approve the device, and the device would then send its data there. It
cannot reach the owner's gateway: the device's signature names the stand-in's key.
But nothing in a Google or passkey sign-in names the owner's gateway, and a valid
certificate proves only that the address is the one listed. Neither the certificate
monitor (it watches only the owner's gateway's own name) nor `ask` (set on the
owner's gateway, which never sees this request) covers it.

So the iOS and Android apps decide:

| The gateway the relay listed                                                                                                                                           | The app                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Presents the key of the gateway this install is paired with now (a strict key pin, from a QR code or an earlier sign-in), and its certificate passes the public checks | sends the request as usual: the gateway joins it or holds it, and a later approval continues by itself; iOS may open the gateway's own approval page                                                                                                        |
| Anything else: every gateway, for a new phone; a key that differs from the pinned one; a certificate that fails the public checks                                      | sets `requireApproval`; shows the code and waits for the owner's OK on a device they already use; after the approval, asks the person to confirm the codes matched before it pairs; iOS opens no approval page, which the listed gateway would serve itself |

The owner's own gateway then holds the request whatever its policy, notifies the
owner's admin devices, and lists it with the same code. A stand-in can say it
approved, but the owner never saw the code on a device of theirs, so they do not
confirm it. This costs a new phone one approval and one confirmation on first
setup. CLI and collector pairing always uses that independent comparison; a
publicly logged certificate never removes it.

### What the gateway checks

A `deviceKey` whose signature, challenge or SPKI hash fails is refused with 403,
because it means the request was not meant for this gateway. Otherwise the
request joins only when all of these hold:

- `proof` verifies: Google signature, issuer, audience from the gateway's own registry (the official relay's public Google client IDs, compiled into the gateway, never taken from the relay or the environment), expiry and nonce; or the passkey signature against the pinned public key with this `nonce`-bound challenge, the relay's RP ID and a trusted origin.
- The proof is at most 10 minutes old.
- The sign-in is confirmed on this gateway and was made where no relay page could
  make it (see the rules above): a confirmed passkey's `gateway-passkey` assertion or
  Android-app assertion, or an official app's Google token for a confirmed Google
  account.
- Policy is `automatic` (the default once linked) and `requireApproval` is not set.

If not, a valid attestation holds the request for approval. Approving a held
request can also confirm its sign-in (`canTrustSignIn`), but only one made where no
relay page could have made it (a passkey on the gateway's page or in the Android
app, or an official app's Google token), and only when the relay's credential
list for the linked account names it: that Google account, or that credential id
with that public key. If the list can't be read, nothing is offered.

### Each sign-in is for one purpose

A sign-in on the relay's page is made for one thing, and the gateway accepts it
only for that thing (`SignInPurpose` in `device-enrollment.ts`):

- **Joining a device** commits to the enrollment nonce as it is, the value the
  device computed from its own key. `/devices/account/request` checks only this.
- **Linking a gateway**, by connecting a new one (`/_relay/v3/signup/start`) or
  from its account page (the account browser's `owner-link`), commits to
  `signInProofNonce("gateway-link", nonce)`: the gateway's nonce hashed under
  its own label. The link callback and the signup's completion check only this.

Whoever starts a link chooses its nonce, and anyone with an owner key can start a
signup, so without the label a sign-in made to link a gateway could be accepted
as a device's enrollment sign-in. With it, a link sign-in commits to a hash no
enrollment nonce can equal, and an enrollment sign-in never pins a link. Endorsements and countersignatures commit to their own labelled
nonces (`passkeyEndorsementNonce`, `passkeyCountersignatureNonce`, the latter inside
`gatewayPasskeyPinBinding` when a passkey is confirmed) and are verified only as such. The native apps sign enrollment nonces only, so they are
unaffected.

### Passkeys on the gateway's own page

A sign-in made on a relay page is only as trustworthy as the page: script the
relay serves chooses the WebAuthn challenge (and the iOS app presents the same
`https://relay…` origin). A `gateway-passkey` assertion is made on the gateway's
own page instead, which the relay can't serve without a certificate for the
gateway's name:

```json
{ "type": "gateway-passkey", "challenge": "…", "credential": { "…": "WebAuthn assertion" } }
```

- `challenge` is a one-use value the gateway issued (`GatewayPasskeyCeremonies`,
  three minutes) and spends on first use. The proof carries no salt and no time.
- The WebAuthn challenge is `gatewayPasskeyChallenge(purpose, origin, challenge,
binding)`. Purposes: `device-enrollment` (the request's `/devices/account/challenge`
  value, bound to its `enrollmentNonce`), `approve-request`
  (`gatewayPasskeyApprovalBinding`), `pin-passkey` (`gatewayPasskeyPinBinding`) and
  `step-up` (`gatewayPasskeyStepUpBinding`). The test file holds the vectors.
- The RP ID is the relay's host, as for every account passkey. The expected
  origin is the gateway's own: `https://` and its hosted name
  (`hostedGatewayHostname(gatewayId, relay host)`), which the gateway derives
  itself. If the public origin the gateway saved is anything else (a custom
  domain, or a name the relay returned), the gateway has no origin to vouch for
  and only the official Android app can make one. The Android app's
  `android:apk-key-hash:` origins are compiled into the gateway
  (`OFFICIAL_ANDROID_PASSKEY_ORIGINS`), like the Google clients.
- A response made in a cross-site frame (`crossOrigin` or `topOrigin` in its
  client data) is refused, for every passkey proof.
- The public key is one the gateway chose: never one that arrives with the proof.
  The signature counter is kept with the key and must move forward when it is
  not zero.

A sign-in the owner confirmed in such a ceremony is a confirmed sign-in
(`confirmedSignIns` in `account-link.json`, `ConfirmedSignIn`), recorded with
how it was confirmed (`via`). The field is top-level so that a gateway version
that predates it drops it on save, which leaves nothing confirmed; an entry the
running version can't read is dropped the same way. A new link starts with none.

The owner confirms a passkey as the last step of connecting: the account page
(Settings → Omnesis account) shows a "Finish setting up" checklist while nothing
is confirmed. What the step asks depends only on what the account has, so a relay
that lies about it can only make the step fail:

- a passkey pinned here, or one the account listed when the gateway last read it
  (`deviceEnrollment.accountPasskey`), and an origin of its own: "Continue with
  passkey" runs the
  `pin-passkey` ceremony below on the gateway's own page. On any other address
  (the LAN or tailnet portal) the same button opens the gateway's own page
  already signed in (the portal handoff below) and the ceremony starts on load;
- otherwise, with an origin of its own and under automatic joins, "Add a passkey
  (optional)": one button opens the relay's account page with `?add=passkey`,
  which adds a passkey (Passkeys added later, steps 1 and 2) and sends the person
  back. The portal reads the account again when its tab is shown, the new passkey
  is pinned from its endorsement, and the step becomes the ceremony above, headed
  "Adding a passkey · step 3 of 3" in the tab that started it.

A gateway with no origin of its own shows no checklist: no passkey can be used
there, and its devices are approved from Devices (a phone that signs in with
Google in an official app and is approved with its sign-in trusted confirms that
Google account). "Not now" keeps a one-line reminder under Sign-ins on your account.
Connecting from another address ends on the gateway's own page once its
certificate is valid, for an account with a passkey.

Outside setup, every passkey row under Sign-ins on your account that is not
confirmed here, on a gateway with an origin of its own and no incident hold,
reads "Waiting for you to use it once on this gateway" and, where the browser
supports passkeys, offers "Use it now". It runs the same `pin-passkey` ceremony
for that passkey: on the gateway's own page the prompt's `allowCredentials` is
narrowed to the row's id when the listing names it (a hint for the browser
only), and from any other address it opens the gateway's own page signed in, as
the checklist does, where the prompt starts on load. This is how a passkey added
after setup is confirmed on a gateway; through the relay, confirming it then also
needs a step-up with a passkey already confirmed here, which the portal's
step-up sheet asks for. While the checklist shows, the rows leave the step to it.

The ceremony itself:

1. `POST /admin/cloud-relay/passkeys/confirm/options` (admin) reads the
   account's listing and issues a `pin-passkey` ceremony: `{ purpose, rpId,
origin, challenge, binding, webauthnChallenge, expiresAt, allowCredentials? }`.
   The binding is `gatewayPasskeyPinBinding(gatewayId, accountId, signIns)`, where
   `signIns` are the `signInDigest`s of every sign-in the listing names, less those
   the owner removed here or the account withdrew (none when the listing can't be
   read). The gateway keeps `signIns` with the one-use challenge; nothing the page
   sends back chooses them.
2. The page asks for one of the account's passkeys. The options name the
   passkeys the account lists (`allowCredentials`), so the browser doesn't offer
   a passkey of an older, deleted account. The list is a hint for the prompt only.
3. `POST /admin/cloud-relay/passkeys/confirm` (`{ proof }`) recomputes the binding
   from the kept `signIns` and the link as it stands, and verifies the assertion
   against the public key the relay lists for that credential id on the linked
   account. A wrong key in the listing only makes the check fail: the private key
   never leaves the owner's authenticator. Confirming lifts the owner's own decline
   or a withdrawal of that passkey. A passkey that neither the listing nor this
   gateway knows is refused as `passkey-not-on-account` (and on
   `/devices/account/request` as `PASSKEY_NOT_ON_ACCOUNT`), so a page can say it
   belongs to another account; a failed check stays `passkey-not-confirmed`.
4. The same assertion is the passkey's countersignature of `signIns` (Passkeys
   added later). Each one the account still lists, other than the passkey itself,
   is pinned as `countersigned` unless the owner removed it here or the account
   withdrew it; one the account no longer lists is withdrawn. These pins are
   suggestions like any other: only the passkey is confirmed.

A confirmation goes away when the account stops listing the sign-in, or when the
owner removes it. `GET /admin/cloud-relay/trusted-sign-ins` lists each pin with
its source and whether it is confirmed (and how); the portal's Sign-ins on your
account section and `omnesis cloud trusted-sign-ins` show the same.

A device joins with a passkey on the gateway's own page the same way, without
the relay's account page:

1. `POST /devices/account/passkey/options` (public, rate-limited like
   `/challenge`) takes `{ requestId, kind, name, secret, devicePublicKey }` and
   returns a `device-enrollment` ceremony: a fresh `/devices/account/challenge`
   value and the WebAuthn challenge bound to the request's `enrollmentNonce`.
   `/devices/account/config` advertises `gatewayPasskey: { rpId, origin }` when
   the gateway has an origin of its own.
2. The device signs `enrollmentSignatureTranscript` for that same challenge and
   sends `/devices/account/request` with `proof: { type: "gateway-passkey", … }`.
   The proof's `challenge` must be the one its `deviceKey` answers.
3. The gateway checks the assertion against the key the owner confirmed here,
   else the key pinned here, else the key the account lists. The first two are
   trusted; a listed key only lets the request wait for a person, with no relay
   attestation needed, since the passkey itself signed on the gateway's page. An
   assertion that does not verify is refused outright.

The ceremony's options name the passkeys confirmed or pinned here
(`allowCredentials`); approval and step-up ceremonies name only confirmed ones.
`/devices/account/config` also says `accountPasskey` (a passkey is pinned or
confirmed here) and `passkeyApproval` (a passkey is confirmed here, the gateway
has an origin of its own and no incident holds it); the approval view of a held
request carries `passkeyApproval` too. Pages offer a passkey button only when
these say it can work.

The portal's login page offers "Continue with passkey" (only when the account has
a passkey; on the gateway's own origin it signs in here, elsewhere through the
account page) and "Continue with Google", which always waits for approval. The
token and pairing-code form sits behind "Have a pairing code? Enter it". A
browser with its own device key continues by itself once its request is approved;
the keyless Google pairing keeps its "Codes match" button.

### Opening the gateway's own page from another address

A portal signed in at a home address can open the gateway's own page signed in
(`packages/gateway/src/http/routes/portal-handoff.ts`, cloud relay only):

1. `POST /portal/api/handoff` (portal session, admin, CSRF) returns
   `<origin>/portal/settings/account#portal-handoff=<code>[&next=confirm-passkey]`.
   It is refused while the gateway has no origin of its own, which includes a
   certificate incident.
2. The page there takes the code out of the address bar on load and sends it to
   `POST /portal/api/handoff/redeem`, which opens a session for the same credential
   with at most the minting session's scopes.

A code lives in memory for one minute and is spent by any attempt to redeem it.
It is redeemed only with an `Origin` equal to the gateway's own origin, only while
that is still the gateway's origin, and only while the minting session is valid.
It travels in the fragment, so no server (the relay included) receives it, and it
is never logged. The new session's requests arrive through the relay, so step-up
applies to them as to any other.

The Android app joins the same way after a passkey sign-in, with one more
passkey prompt. The relay's ceremony only finds the account's gateways; the
join is signed again, in the app, for the gateway's own challenge:

1. Over the pinned connection, the app reads `/devices/account/config`. Only a
   gateway that advertises `gatewayPasskey` with the build's relay host as
   `rpId` gets an assertion; any other gets the relay's ceremony as evidence and
   holds the request for a person.
2. It asks for `/devices/account/challenge` with an empty body, so the gateway
   commits to its part of the comparison code before it learns the request's
   secret, as for every app request. (`/devices/account/passkey/options` needs
   the secret first, so the app does not use it.)
3. It computes `gatewayPasskeyChallenge("device-enrollment", appOrigin,
challenge, enrollmentNonce)` with its own `android:apk-key-hash:` origin (the
   SHA-256 of its signing certificate), never an origin a server names, and
   refuses an assertion whose client data names another origin, challenge or
   type, or a cross-site frame.
4. It sends `/devices/account/request` with that `challenge` in `deviceKey` and
   the `gateway-passkey` proof.

A Google sign-in is not signed again. The relay's `issuedAt` must be within a
minute of the phone's clock.

The Android approval sheet offers "Approve with passkey" for an app's request
when the gateway advertises `gatewayPasskey` for the build's relay: it gets the
`approve-request` ceremony from `/devices/account/approval/options`, signs it
with the app's origin (the gateway's `origin` and `webauthnChallenge` are for its
web page and are ignored), and posts `/devices/account/approval` with `{
requestId, proof, trustSignIn? }`.

A held request can be approved with the owner's passkey on the gateway's page:

- `GET /devices/account/approval/:requestId` (public) returns the request's name,
  kind, comparison code, creation and expiry time, and whether the requesting
  browser's own key is required (`deviceKeyRequired`, for a portal's request).
  The portal renders it at `/portal/approve#<requestId>` with no login.
- `POST /devices/account/approval/options` (`{ requestId }`) issues an
  `approve-request` ceremony bound to `gatewayPasskeyApprovalBinding(requestId,
device key, code)`.
- `POST /devices/account/approval` (`{ requestId, proof, trustSignIn?,
deviceSignature? }`) approves it as a person would. Only a passkey the owner
  confirmed on this gateway counts; a key the relay lists is never enough. A
  portal's request also needs `deviceSignature`, the requesting browser's
  signature over `approvalDeviceTranscript(requestId, challenge)`, so only that
  browser can approve it this way.

These routes share a limit of ten calls a minute per address, and at most eight
requests wait at once. A link to the approval page can be sent by anyone who
holds a request, including a relay: the page shows the code and the time, and
says to approve only a request one made oneself. The portal's held screen offers
"Approve with your passkey" for its own request, and the devices page offers
"Approve with passkey" for an app's request.

The iOS app sends its own held request there, but only to a gateway it recognised
without the relay (see "Which gateway a new device trusts"): a gateway the relay
merely listed would serve that page itself. A passkey sign-in in the app presents
the relay's origin, so it is always held. While it waits, the app reads
`gatewayPasskey` and `passkeyApproval` from `/devices/account/config` over the
connection pinned to the gateway's key and, only when `passkeyApproval` is true
(a passkey is confirmed here and no security lock is on; absent counts as false),
opens `${origin}/portal/approve#<requestId>` in the system sign-in browser, next to
the comparison code, then polls `/devices/account/poll` as before. It uses that
origin only when it is the pinned gateway's own origin, under the RP ID host and
never that host itself; otherwise, and on a gateway that names none, the request
waits for the owner's OK on a device they already use (the portal on their
computer or the app on another phone), which shows the same code. After a Google
sign-in the app offers the page without opening it. The Android app's "Approve
with fingerprint" on a held request follows the same `passkeyApproval` rule. The
app also refuses relay passkey options whose `issuedAt` is more than 60 seconds
from the device's clock.

Once a held request is approved, an app whose signed request went to a gateway it
recognised without the relay continues on its own: the code the gateway reports is
checked against the app's own computation, and the owner compared it on the
approving screen. That is the same footing an automatic join stands on. An app that
could not recognise the gateway (`requireApproval`) still asks the person to
confirm that the codes matched before it pairs.

On a `428 STEP_UP_REQUIRED` the apps say "Confirm it's you" and, for an approval,
open the gateway's own approval page for that request (the Android app first
offers its own `approve-request` ceremony when `passkeyApproval` allows it); on
`403 STEP_UP_UNAVAILABLE` they say the change can only be made on the computer
running Omnesis. A pairing notification whose route names a `requestId` opens
the list with that request first.

A Google token counts as made in an official app (`native-google`) only when an
official native client presented it: the Android release or test client as
`azp` of a token for the web client, or the iOS client as both `aud` and `azp`.
A token without `azp`, or from a client of unknown type, never does.

### Step-up

Once the owner has confirmed a passkey on the gateway, an administrative action
that loosens it needs that passkey on the gateway's own page first, so an admin
credential alone (a stolen portal cookie, a session a compromised relay rides on)
cannot add a device. The gateway checks this in `gateway/src/http/step-up.ts`.

- **Who steps up:** a request that arrived through the relay (the portal or an app
  on the relay's name), and a device that joined by signing in on its own
  (`enrollment_method = automatic`, or a portal session opened with such a
  device's credential), wherever it connects from. The gateway's own host, the
  local CLI, and devices paired by code, QR or approval never do.
- **For:** approving a held request (`POST /admin/cloud-pairing/decision` with
  `approve: true`, which also covers trusting its sign-in), choosing `automatic`
  (`PUT /admin/cloud-relay/enrollment`), confirming a passkey
  (`POST /admin/cloud-relay/passkeys/confirm`), minting a pairing code
  (`POST /admin/devices/pair`), registering a device with its token
  (`POST /admin/devices`), creating a token (`POST /admin/tokens`) and moving a
  device to another access level (`PUT /admin/access/devices/:id/level`). Also
  for downloading a readable copy of an encrypted export
  (`POST /admin/artifacts/:id/readable-download`), which decrypts the whole
  library.
- **Never for** what makes the gateway stricter: declining a request, `ask`,
  removing a sign-in, revoking a device. Nor for a phone minting its own
  notification credential: `POST /admin/tokens` for the requesting device itself
  with scopes exactly `["push:claim"]`, sent with that device's bearer token when
  it already carries `push:claim`. That scope only claims and confirms the
  device's own queued notifications, so the new token can do nothing its caller
  can't. Anything else sent to a guarded route needs the step-up.
- Nothing changes before the owner confirms a passkey, or for a gateway with no
  account.

The exchange:

1. The action is refused with `428` and
   `{ code: "STEP_UP_REQUIRED", detail: { method, path, bodySha256, options:
"/admin/step-up/options", header: "X-Omnesis-Step-Up" } }`. `path` includes the
   query string; `bodySha256` is the lowercase hex SHA-256 of the exact body bytes
   (of the empty string when there is none).
2. `POST /admin/step-up/options` (admin) with `{ method, path, bodySha256 }`
   returns a `step-up` ceremony bound to
   `gatewayPasskeyStepUpBinding(method, path, bodySha256, device)`, where the
   device is the caller's own (for a portal session, the device its credential
   belongs to).
3. The owner's passkey asserts on the gateway's own origin (or, for the Android
   app, its compiled origin) and `POST /admin/step-up` with
   `{ method, path, bodySha256, proof }` returns `{ stepUpId, expiresAt }`. Only a
   passkey confirmed on this gateway counts; otherwise `403 STEP_UP_REFUSED`.
4. The same request is sent again with `X-Omnesis-Step-Up: <stepUpId>`. The id is
   good for that one request by that device, for sixty seconds, once: another
   body, path, method or device, a second use, or a late one gets `428` again.

While no step-up can start (a certificate incident hold, or a gateway with no
origin of its own), a guarded action that needs one and the options route answer
`403 STEP_UP_UNAVAILABLE`, with `detail: { reason: "security-lock" }` during an
incident hold; the owner acts on the gateway itself. The portal runs
the exchange inside its request helper: a guarded action prompts for the passkey
and is sent again once.

So that the prompt never comes unannounced, `GET /admin/cloud-relay` and
`GET /admin/cloud-pairing/requests` carry `stepUpRequired`: whether this session's
loosening actions will ask, by the same rule as above. The portal then labels the
button ("Yes, approve with passkey", "Turns on with your passkey"). A `428` that arrives
anyway first shows a short note ("Confirm it's you") before the browser's prompt.
These are labels only: every guarded request is still checked on its own, and a
label never stands in for a step-up.

### Step-up from an app

A native app cannot run the assertion on the gateway's origin itself: it cannot
claim that origin as an associated domain for every gateway. It runs the
ceremony on a gateway page in the system's sign-in browser instead
(`gateway/src/http/step-up-page.ts`), and the step-up id stays between the app
and the gateway:

1. Refused with `428 STEP_UP_REQUIRED`, the app sends `POST /admin/step-up/page`
   (admin, with its own credential) with the refusal's `{ method, path,
bodySha256 }`. The gateway binds a ceremony to that request and the app's
   device, exactly as `POST /admin/step-up/options` would, and answers
   `{ ceremony, page, expiresAt }`: a non-secret ceremony id and
   `<gateway origin>/portal/step-up#<ceremony>`, which lasts five minutes.
2. The app shows `page` with callback scheme `omnesis-step-up`. The page needs
   no login. `GET /devices/step-up/:ceremony` tells it the requesting device's
   name and the action, both in the gateway's words (an app sends neither);
   `POST /devices/step-up/options` with `{ ceremony }` returns the `step-up`
   ceremony and `POST /devices/step-up` with `{ ceremony, proof }` checks the
   assertion with the same verifier as `POST /admin/step-up`, so an assertion
   made on a relay page or a sibling gateway's is refused (`403
STEP_UP_REFUSED`). Confirmed, the page returns to
   `omnesis-step-up://done?ceremony=<ceremony>`. These public routes are rate
   limited like the approval page's.
3. The app sends `POST /admin/step-up/page/result` with `{ ceremony }` and the
   same credential, and gets `{ stepUpId, expiresAt }` once; before the owner
   confirms it gets `409 STEP_UP_PENDING`, and for a ceremony that is gone,
   spent, or opened by another credential `404 STEP_UP_EXPIRED`.
4. It sends the request again with `X-Omnesis-Step-Up`, as above. A second `428`
   (the id expired or was spent meanwhile) starts the exchange over once.

The step-up id never appears in a URL, and the browser that ran the prompt gets
nothing it could use: only the credential that opened the ceremony collects it,
and it is bound to that device's request. While no step-up can start,
`POST /admin/step-up/page` answers `403 STEP_UP_UNAVAILABLE` like the options
route. A gateway that serves these routes advertises `appStepUp` in the
`capabilities` of `/health` and `/status`; an app offers the confirmation only
then. The iPhone app runs it for the Safari extension's token
(`ios/Sources/Omnesis/Transport/GatewayStepUp.swift`), started from
Settings → Safari; approving a device and minting a pairing code from the
phones still answer `428` (or `403 STEP_UP_UNAVAILABLE`) through the relay, and
the Android app does not run it yet.

## Comparison code

A held request shows a code on the new device and on the device that approves
it: six digits in two groups, `465 774`. The person approves only when both show
the same code. That comparison is what stands between the owner and a substitute
gateway (a certificate the relay proposed that is not the gateway's), and it is
how they tell their own request from someone else's.

### Why six digits are enough

The code used to be 80 bits of a hash over the certificate fingerprint, the
request id and the device's secret. Whoever sends a request chooses all three, so
the only thing that stopped a forger from making a second request with the same
code was the cost of 2^80 hashes. Cut to six digits, that derivation would be
broken in about a million hashes, under a second: a substitute gateway reads the
victim's code, grinds a request of its own until the real gateway shows the same
six digits, and the owner approves the forger's device.

A short code is safe only if nobody can pick their input after seeing the other
side's. So the gateway now contributes a random nonce, and commits to it first:

1. `POST /devices/{account,google}/challenge` returns `challenge`. The gateway
   has drawn a random 32-byte `codeNonce` and
   `challenge = pairingCodeCommitment(codeNonce)`, a hash that fixes the nonce
   without revealing it.
2. The device sends its request, which reveals `secret` (32 random bytes it has
   shown to nobody) and names the challenge: in `deviceKey.challenge`, or as a
   top-level `challenge` when the request has no device key. Never both.
3. The gateway spends the challenge and answers with `codeNonce`. The device
   checks `pairingCodeCommitment(codeNonce) == challenge` and refuses to show
   any code otherwise.
4. Both sides compute `pairingComparisonCode` over the request id, the secret,
   a certificate fingerprint and `codeNonce`. The device uses the certificate
   it connected to, the gateway its own. The device also refuses a reply whose
   `verificationCode` differs from what it computed, or a later poll whose
   `codeNonce` changed.

A substitute gateway in the middle has to send the device a challenge before it
learns the device's secret, and has to send the real gateway a request before it
learns the real nonce. Whichever it does first, one side's code is already fixed
by a value it could not see, so the two codes agree only by chance: one in a
million per code. Nothing can be ground offline, because the nonce is revealed
only once the request is fixed, a challenge is spent by its first use (also when
the request is refused), and a repeated request is answered with its first nonce.

This relies on the device's `secret` being unknown to everyone until the request
is sent: it is generated on the device, sent only to the gateway's `request` and
`poll` routes over the pinned connection, and reaches the relay only inside the
enrollment nonce's hash.

### What the code is

```
digest = SHA-256(UTF-8 of JSON array, no spaces:
  ["omnesis-pairing-code-v3", gatewayFingerprint, requestId, secretHash, codeNonce])
code   = (first 6 bytes of digest as a big-endian unsigned integer) mod 1,000,000
```

`gatewayFingerprint` is the lowercase hex SHA-256 of the certificate's DER,
`secretHash` the lowercase hex SHA-256 of `secret` as sent (its 64 hex
characters as UTF-8), `codeNonce` and `challenge` 43-character unpadded
base64url. The code is the six decimal digits, zero-padded, with one space after
the third: that string is what travels as `verificationCode`, what every screen
shows, and what is compared. `formatPairingCode` turns typed input into it
(spaces and hyphens are ignored). Forty-eight bits reduced modulo a million
leave each code within four parts in a billion of equally likely.
`pairingCodeCommitment(codeNonce)` is the unpadded base64url SHA-256 of the JSON
array `["omnesis-pairing-code-commitment-v1", codeNonce]`.

### How many tries a forger gets

Only someone who can get a request admitted can put a code in front of the
owner: the relay, with its attestation, or someone the owner signed in for.
Each admitted request shows one independent code, and:

- at most 8 requests wait for approval at once; a further one is refused with
  429 before its nonce is revealed, and only the owner's decision or expiry
  frees a place;
- a request lives ten minutes and its code never changes;
- challenges last two minutes, and `challenge`, `request` and `authorize` share
  one limit of 10 calls a minute and 100 an hour per address.

So while the owner compares, a forger has at most 8 codes in the list, and at
most 16 over the ten minutes a request lives: a chance of 8 to 16 in a million
per pairing the owner attempts, with a list full of requests the owner did not
make. A failed attempt cannot be retried without the owner starting over.

### Where it is shown

| Flow                                                             | New device                                                 | Why the code matters                                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| App signs in (`/devices/account`, device key)                    | Computes it; compares it for an unrecognised gateway key   | Independently identifies the owner's gateway, beyond the proposed certificate |
| CLI or collector signs in (`/devices/account`, device key)       | Always asks for the code from a trusted device or terminal | A logged certificate does not establish which gateway belongs to the owner    |
| CLI over SSH or a typed connect code                             | Always asks for the code from a trusted device or terminal | Same verification is required when sign-in finishes on another machine        |
| Google pairing without a device key (`/devices/google`)          | Computes it; the CLI always asks for it to be typed        | The code is the only check on the proposed certificate                        |
| Portal signs in itself (device key, or the account page handoff) | Computes it after its own challenge and request            | Tells requests apart                                                          |
| Portal returning from a sign-in redirect (no device key)         | Computes it from `poll`; there is no challenge             | Tells requests apart                                                          |

In the last flow the gateway starts the request itself when the browser returns,
so there is no challenge and the nonce is simply drawn. Nothing is lost: a
browser runs the page its server sent over a connection the browser verified, so
no code shown by that page can detect a substitute server, here or before.

Approving devices show `verificationCode` as listed by
`GET /admin/cloud-pairing/requests`: the portal's pairing requests, the iOS and
Android approval sheets, and `omnesis cloud requests`. `omnesis cloud approve
<id> --code` takes the code typed from the new device.

Each listed request also carries what the approval card shows about it:
`createdAt`; `signInEmail`, the address Google verified in the token the gateway
checked itself (never a label from the relay or the device); and, for the choice
to remember the sign-in, `rememberByDefault` (offered as remembered only when
nothing is confirmed on this gateway yet, the sign-in is the one the gateway
verified when it was linked, the device was never removed, and a Google sign-in
shows its address) and `otherGoogleAccount` (a Google account other than the one
the gateway was linked with, compared by the same account digest; it can't be
remembered from the card). These only decide how the card reads: approving and
confirming still go through `canTrustSignIn` and the gateway's own checks.

The administrator phones' notification for a held request reads "Is this you?"
and names the device; tapping it opens that request, whose id the notification
route carries (`route.requestId` on `device-pairing`). The notification for a
device that joined on its own ("New device connected") carries
`route.deviceId`. Neither carries a code or an approve action. After a deny, the
portal offers "Make new devices always ask me", which writes `ask` and so needs
no step-up.

## Device rows

A sign-in enrollment creates a new row. It adopts an existing row only when that
row's stored device key equals `K`, which the signature has just proved; install
IDs, previous IDs and names never select a row for these pairings. The row records
key, method (`automatic` or `approved`), sign-in kind, the id of the sign-in it
joined with (`enrollment.signInId`: the id `omnesis cloud trusted-sign-ins` shows,
so a passkey id or a Google account's digest) and join time. The portal shows the
sign-in in the device's details.

### One device, however it pairs

Sources, memberships and sync cursors hang off the device id, so a phone has to
land on its own row whichever way it pairs next. A pairing with a code adopts by
install id, previous id or name, as it always has. A sign-in adopts only by `K`,
and a row paired with a code has no `K` until the device binds it:

1. While paired, the app asks `POST /devices/key/challenge` and sends
   `POST /devices/key/bind` with `{ devicePublicKey, challenge, signature }`,
   signing `["omnesis-device-key-binding-v1", deviceId, challenge, thumbprint(K)]`
   with its device token. The token says which row; the signature proves `K`.
2. The gateway fills the row's empty key slot and records nothing else: the row
   stays a code pairing, with no `enrollment` in any response. A row that holds
   another key keeps it (`409 DEVICE_KEY_DIFFERS`), a key another row of the kind
   holds stays there (`409 DEVICE_KEY_HELD_ELSEWHERE`), and binding the key the row
   already holds is a no-op `200`. Binding releases an earlier hold on `K` (below):
   the device redeemed a code the owner minted, which is the owner's approval.
3. A gateway that serves these routes advertises `deviceKeyBinding` in the
   `capabilities` of `GET /status` and `GET /health`, and the apps call them only
   then. They bind on every foreground and after every pairing until the gateway
   answers, once per pairing generation. A pairing with a code clears the row's key
   (it proved nothing about `K`), so the next generation binds again.

No TLS key is bound into the transcript: binding gives the signer nothing its token
does not already give it, and only an empty slot is filled.

### Revocation sticks

Revoking or forgetting a device that holds a device key records the key in
`revoked_device_keys`. A request signed by that key never joins automatically,
whatever the sign-in and the policy: it is held with a comparison code and
`revokedDevice: true` in `GET /admin/cloud-pairing/requests`, so whoever holds the
lost device cannot bring it back by signing in again. One approval restores it:
the redemption adopts the revoked row (same id, sources and cursors), clears
`revoked_at` and releases the key. Only an approval does; an automatic redemption
that meets a held key is refused. Installing the app again makes a new key, and that
request is judged on its sign-in like any other device; removing the sign-in
(below) covers that.

A device that unpairs itself (`DELETE /admin/devices/:id` with its own token, which
is what Unpair in the apps sends) left on its own: its key is not held. Signing in
with it again adopts the revoked row automatically under the ordinary policy, as a
new device would join, so unpairing and signing in with the account keeps the
device. The owner revoking or forgetting it afterwards holds the key as above.
The apps match this: Unpair stops collection but keeps each phone source's switch,
its choices and the Photos delivery epoch for the device id they were made on, so
a pairing that returns that id resumes from the gateway's per-device cursors; a
pairing that returns another id starts the phone's sources from their defaults.

`omnesis cloud remove-sign-in <id> --revoke-devices` (the route's
`?revokeDevices=true`) also revokes every paired device that joined with that
sign-in, after the sign-in is removed, and holds the key of each one that unpaired
itself. Without the flag those devices stay paired.
The portal's revoke dialog for a device that joined by signing in offers to stop
trusting that sign-in as well, unticked by default.

## Trusted sign-ins

`<config>/cloud-relay/account-link.json` holds the link, `enrollmentPolicy`
(`automatic`, `ask`; absent means `automatic`), `confirmedSignIns` (what joins
without a person) and `trustedSignIns` (suggestions, below). Link and signup
flows deliver one proof, verified and pinned locally. Gateways poll
`GET /_relay/v3/account-browser/credentials`, which lists Google subject digests
and passkeys as `{id, publicKey, endorsement?}`; a pin missing from that list, or a
passkey pin whose key differs from the listed one, is dropped.

To a gateway that sends `omnesis-credential-evidence` (one that drops passkey
fields it doesn't know), each passkey also carries its `label` and `createdAt`
(Unix seconds), so the owner can tell passkeys apart. The relay chooses both, so
they are display only: the gateway reads a label as text (control, format and
separator characters become spaces, at most 80 characters, anything else is no
label), keeps them in memory with the last listing it read, never in
`account-link.json`, and adds them to a pinned or confirmed passkey's status row
only under the same id and key. No trust decision reads them. The portal shows a
label as it is only when it is one of the account page's own ("Passkey on Mac"),
quotes any other, and tells two rows of a kind apart by the end of their ids
whatever their labels or dates, so a label can't pass for the row's own words or
hide a lookalike. A relay from before
them lists neither, and the row reads as before ("Passkey · added" the day this
gateway pinned it).

A link with no stored policy behaves as `automatic`: linking is the owner's
consent, and there is no separate first choice. Only an explicit `ask` holds
every request. Until the owner confirms a sign-in on the gateway, the status says
`confirmationNeeded` and every request is held anyway: linking pins the link page's
sign-in only as a suggestion, and the portal's account page asks the owner to
confirm their passkey on the gateway's own page right after linking. A gateway
upgraded from a version without confirmations starts the same way: its pins become
suggestions, its policy and refusals are kept, and devices that already joined stay
(they are marked "Joined with Omnesis account" in Devices, for review). The file is written only by local owner actions (the Omnesis
account settings in the portal or the iOS and Android apps, `PUT /admin/cloud-relay/enrollment`,
`omnesis cloud connect --ask-first`), so the relay can neither set nor clear the policy. A gateway that
is not linked joins nothing by sign-in, and a linked gateway with no trusted
sign-ins still holds every request for approval.

The policy and the owner's refusals (declined and withdrawn sign-ins) outlast the
link. Linking again keeps the policy, for any account, and keeps the refusals
when it is the same account. Disconnecting the gateway and a deleted account drop
the link and its pins but leave these in the file, marked `dormant`, which reads
as a gateway with no account until the next link. Nothing is kept when there is
nothing to keep: then the file is removed.

### Passkeys added later

A passkey added to an existing account must be usable at once, without an
approval, and without the gateway believing the relay's list. And one account
should behave as one: a gateway linked with the new passkey should suggest the
sign-ins the account already had, as a gateway linked with one of those suggests
the new passkey. So the new passkey and a sign-in the account already has each
sign for the other, in three prompts when the account already has a sign-in:

1. The account page creates the passkey ("Adding a passkey · step 1 of N"). The
   relay verifies it and holds it in memory for five minutes; nothing is stored.
2. The person confirms with Google or another of the account's passkeys ("step 2
   of N"). That sign-in commits to `passkeyEndorsementNonce(credentialId,
publicKey)` the way an enrollment sign-in commits to its nonce
   (`googleProofNonce`, `passkeyProofChallenge`). This is the endorsement, and
   also the proof of presence, so adding asks for no earlier confirmation. The page
   names each of the account's other passkeys by its label and creation date and
   asks only for the one a button names; where the account has Google it offers
   Google first and again under the passkeys ("Don't have that passkey here?"),
   since WebAuthn can't tell the page which passkeys this device holds. The
   passkey being added is never offered. The relay then stores the passkey with
   its endorsement and lists it at `GET /_relay/v3/account-browser/credentials`
   (`passkeys[].endorsement`).
3. On each gateway, the owner uses the new passkey once on the gateway's own page
   (the `pin-passkey` ceremony above, "step 3 of 3" when the gateway's setup
   started the add). That one assertion confirms the passkey there and is its
   countersignature: the binding commits to `passkeyCountersignatureNonce(accountId,
signIns)`, the account's sign-ins as the gateway read them, hashed to a fixed
   size so the binding grows linearly with the account.

N is 3 when the page was opened from a gateway's setup (`?add=passkey`, kept in
the page's `sessionStorage` across a Google round trip) and 2 otherwise. A passkey
that creates an account (signup) has nothing to vouch for it: creating it and the
gateway's step are its two prompts.

A gateway pins, repeating until nothing changes:

- (`endorsed`) a listed passkey whose endorsement verifies against that id and
  key, when the endorsement's signer is already pinned: a Google subject by
  Google's signature, a passkey against its pinned key. A passkey can't vouch
  for itself.
- (`countersigned`) every listed sign-in a pinned passkey countersigned, when the
  countersignature verifies against that passkey's pinned key for this gateway's
  own account id; and, when the owner confirms a passkey here, every listed
  sign-in that confirmation countersigned.

Each proof is verified at most once per sync, and only once its claimed signer is
pinned.

So trust runs both ways. Linked with Google, a gateway learns the passkey from
Google's endorsement; linked with the passkey, it learns Google once the owner
confirms the passkey on that gateway, which every gateway needs before anything
joins by itself (see "Passkeys on the gateway's own page").

Relays before this flow asked the new passkey to sign on the account page as a
separate step, with the challenge `passkeyProofChallenge(salt, issuedAt,
passkeyCountersignatureNonce(accountId, signIns))`, and stored that signature
beside the passkey. The relay keeps, lists and removes those it holds:
`passkeys[].countersignature` with its `proof` and `signIns`, listed only to a
gateway that sends the header `omnesis-credential-evidence: countersignature-v2`
(a gateway from before it parses the listing strictly and would refuse the whole
of it). Gateways verify them as above. They drop fields they do not know, drop an
endorsement or countersignature they can't read (which only means trusting
less), and read up to 256 KiB. A gateway of any version keeps working with a
relay of any version: an older relay still asks for the separate signature, which
a newer gateway verifies; a newer relay asks for none, and an older gateway then
learns the account's other sign-ins only by approving devices, never more trust
than before. The confirmation's binding is computed and checked by the gateway
alone, so its portal and it always agree.

An endorsement can't be read backwards. A Google token whose nonce names passkey
P shows only that the holder of that Google account named P, and P's id and key
are listed to every gateway of the account: anyone holding any Google account (or
any passkey) can make such a proof for P through a page that computes that nonce.
A gateway that trusts P must not trust whoever did. Only P's own signature says
that P's holder stands behind another sign-in, which is why the confirmation
countersigns.

What a gateway accepts, and why a relay can't use it to add a sign-in:

- The signature is checked against a key the gateway pinned itself, or for a
  confirmation the key the account lists for a passkey made on the gateway's own
  origin, never one the relay offers with the proof. A list, a key, or a proof by
  a passkey or Google account the gateway does not trust adds nothing.
- The signed list is in the nonce. A relay that adds, drops or swaps a sign-in in
  it, moves a stored countersignature to another passkey, or replays one from
  another account (the account id is in the nonce) has a signature that no longer
  verifies, and the gateway pins nothing from it. A confirmation's list is the one
  the gateway kept with its challenge.
- It can't stand in for anything else: the nonces of a countersignature, an
  endorsement and an enrollment are hashes under different labels, and a
  confirmation's binding names the gateway and the account.
- A relay that lists a sign-in of its own when the gateway builds a confirmation's
  list gets a `countersigned` suggestion from that listing alone: the owner never
  sees the list. That is the most it gets. A suggestion never makes a sign-in
  trusted, a confirmation countersigns at most 16 sign-ins (an account's limit),
  and no evidence pins a passkey under the id of one confirmed here with another
  key: the confirmed key is the only one the gateway uses for that id.
- A relay that withholds an endorsement only leaves a sign-in held for approval.

Stored signatures are checked as of when they were made, not against the
10-minute limit: each names fixed sign-ins and can do nothing else, and a gateway
that was offline, or linked months later, must still be able to accept them. A
passkey's key never expires and nobody can retire it, so a countersignature
verifies for as long as the gateway pins that passkey. A Google endorsement stops
verifying once Google retires its signing key (its `kid` is no longer
published): the gateway can no longer tell a genuine old token from a forged one,
so that passkey falls back to approval. A future-dated proof never verifies.

Gateways sync hourly, and when a verified sign-in they do not trust arrives,
Google or passkey, so a device that signs in with a sign-in the account confirmed
joins at once. A sign-in starts at most one fetch every two seconds, and callers
share a fetch that is already running. The portal's account page also asks for a
sync when it opens or regains focus (`POST /admin/cloud-relay/account/refresh`,
admin only), so a passkey the owner just added on the relay's account page shows
within seconds. That is the same sync, at most one every 15 seconds, with a call
inside that window queuing one more at its end; it applies the rules above and
can trust nothing they would not.

#### Removal is durable

A sign-in removed from the account must not come back if the relay is compromised
later, so removal is recorded on both sides:

- The relay deletes every countersignature that names a removed Google account or
  passkey, along with the passkey's own. A signature can't be edited, so the
  passkey that made it keeps its other trust but no longer vouches for anyone.
- A gateway withdraws (`withdrawnSignIns`, by `signInDigest`) every sign-in it had
  pinned that the account stops listing, a passkey listed under another key, and
  every sign-in a verified countersignature names that the account no longer
  lists. No endorsement or countersignature pins a withdrawn sign-in again,
  whatever a relay lists later, and neither do they pin one the owner removed on
  the gateway (`declinedPasskeys`, `declinedGoogle`). Only approving a device that
  signed in with it does, which lifts both. Linking the gateway to the same account
  again keeps both lists, except for the sign-in it links with; linking it to
  another account starts without them.
- A confirmation whose countersigned list names a sign-in the account no longer
  lists by the time the assertion arrives (removed while the owner was confirming)
  withdraws that sign-in instead of pinning it.

A gateway learns of a removal only from the listing. One that did not sync
between the removal and a later compromise of the relay can't tell a sign-in the
account removed from one it still has, and a compromised relay can list it again
with the evidence it kept. When a sign-in is removed because it may be in the
wrong hands, also remove it on each gateway (`omnesis cloud remove-sign-in <id>`,
with the id `omnesis cloud trusted-sign-ins` shows on a gateway that trusts it,
and `--revoke-devices` to revoke the devices that joined with it) so
that gateway declines it whatever it is told later. A gateway that never trusted
it declines it in advance. The same applies to Google
pins removed on a gateway before `declinedGoogle` existed: that removal was not
recorded, so remove them again.

### When a sign-in still waits for approval

Under `automatic`, a verified sign-in is held for approval with a comparison code
whenever it is not a confirmed sign-in made where no relay page could make it.
Before confirmations existed, the cases below were the only ones held; they still
are, and are now joined by every relay-page sign-in:

1. The gateway's owner chose `ask`, the request set `requireApproval`, or the
   gateway is on a certificate incident hold (below).
2. The sign-in is new to the account, and nothing the gateway trusts vouched for it.
3. The gateway was linked with a passkey the owner has not confirmed there yet,
   and the sign-in is one the account had before that passkey: for example the
   Google account the account was created with. The only evidence tying the two
   may be Google's endorsement of the passkey, which proves nothing in that
   direction (above). Confirming the passkey on the gateway countersigns the
   account's sign-ins, which then become suggestions; approving one such device
   pins the sign-in for good.
4. A Google account linked to the account later ("Link Google"): nothing signs for
   it in either direction, so each gateway learns it by one approval.
5. A passkey vouched for by Google with a signing key Google has since retired,
   or a sign-in the gateway's owner removed there.
6. The device key belongs to a device the owner revoked or forgot (Revocation
   sticks, above). A device that unpaired itself is not held for that.

Each pin records its `source`: `link-page` (the relay's link or signup page),
`approval` (approving a request signed in on a relay page: desktop or portal),
`endorsed` (a passkey added later that a pinned sign-in vouched for), `countersigned`
(another of the account's sign-ins, which a passkey signed for: when it was confirmed
here, or on an earlier relay's account page) or
`native-app` (approving a request signed in in the iOS or Android app).
`omnesis cloud trusted-sign-ins`, `GET /admin/cloud-relay/trusted-sign-ins` and
the portal's New devices section list each pin with its source and whether it is
confirmed, and `omnesis cloud remove-sign-in <id>` drops and declines one (and its
confirmation), or declines in advance one the gateway does not trust, and with
`--revoke-devices` revokes the devices that joined with it. Since only
confirmations make a sign-in trusted, the sections on pinning (Passkeys added
later, Removal is durable) describe how suggestions are kept, not what joins.

### Certificate incident hold

The gateway's certificate monitor watches Certificate Transparency for
certificates issued for its public name. One whose key is not the key the
gateway serves means someone else may be able to pose as the gateway, so the
gateway goes on an incident hold:

- every new device waits for approval, whatever the owner chose;
- the owner's administrator phones get a generic notification;
- the portal's Omnesis account page and `omnesis cloud status` say so;
- a sign-in made on a page served under the gateway's own name proves nothing
  while it lasts (`gatewayOriginAssertionsRefused`), and no step-up starts or
  counts, so an action that needs one is refused until the hold is lifted.

The hold is saved with the owner's other local choices before the monitor
records the incident, so it survives restarts, unlinking and linking again, and
the account being deleted. Nothing the relay sends lifts it. The owner lifts it,
after looking into the certificate, with `omnesis cloud incidents ack` on the
gateway host (`omnesis cloud incidents list` shows what is held). The gateway
refuses the acknowledgement when it arrives through its relay, however it is
authenticated. A certificate already acknowledged does not put the hold back;
another one does.

## Relay surfaces

- `POST /_relay/v3/native/start` also returns `salt`; `googleNonce = googleProofNonce(salt, nonce)`.
- `POST /_relay/v3/native/passkeys/options` also returns `salt` and `issuedAt`, with the bound challenge.
- `POST /_relay/v3/native/passkeys/complete` also returns `credentialPublicKey`.
- Browser and desktop operations need a fresh sign-in on that operation, even with a session cookie. Browser redemption returns `signInProof`; desktop redemption only as below.
- `POST /_relay/account/api/passkeys/authenticate/options?endorse=<id>` and `…/complete?endorse=<id>` run the endorsement (Passkeys added later, step 2), bound to the browser that created the passkey; the options offer only the account's other passkeys. `…/register/confirm?endorse=<id>` stores the passkey once that sign-in vouched for it.
- `POST /_relay/account/api/portal/start` and `POST /_relay/account/api/portal/handoff` let the plain account page's sign-in serve a gateway's portal; see the handoff section below.
- A sign-in link (`GET …/begin?operationId=…&ticket=…` for gateway sign-up, the account browser, Google sign-in and desktop sign-in) changes nothing: it shows a page with one Continue button that posts the same fields back to the same path, same-origin. That press binds the operation to the browser. The first browser keeps it; the same browser reopening the link or typing the connect code goes straight back, and any other browser gets 409 ("opened in another browser"). Link scanners fetch these links without cookies or scripts, so they can neither take a sign-in over nor break the person's.

## Desktop sign-in proves the same machine

A CLI or collector's sign-in happens in a browser, so the proof could be phished:
someone starts `POST /_relay/v3/desktop/start` with their own device key and
sends the owner the link or code. The proof leaves the relay only to a desktop
that shows the sign-in finished on its own machine (RFC 8252 §7.3):

1. The client listens on `127.0.0.1` on a random port, single-use, for the life
   of the operation, and sends `loopbackPort` in `desktop/start`.
2. After the browser confirms, the relay redirects it to
   `http://127.0.0.1:<port>/omnesis/callback?operationId=…&completion=…`, with a
   fresh 32-byte `completion` whose hash it keeps on the operation. The listener
   accepts only that path, its own `Host` and the operation it started, and its
   page says the sign-in finished and can be closed.
3. `POST /_relay/v3/desktop/redeem` returns `signInProof` only with the matching
   `completion`. For 15 seconds after confirmation a redemption without it stays
   `pending`, so the browser can arrive; after that it returns discovery
   without a proof.

A phished link sends the owner's browser to the owner's own loopback, so the
attacker never learns `completion`. Without a proof the gateway holds the request
for approval with a comparison code, as for any unverified sign-in. With one, it
holds the request too: the sign-in was made on a relay page (see the rules at the
top), so the loopback only keeps a phished link from producing a proof at all.

## The account page hands its sign-in to the portal

Someone who signs in on the relay's account page and then opens a gateway from
its list would otherwise sign in twice: the gateway wants a proof bound to a
device key, and a plain account session carries none. So on the plain account
page the sign-in itself is made for the portal, the way a native app makes it:

1. Before "Sign in with Passkey" or "Sign in with Google", the page generates
   a P-256 key, a `requestId`, a `secret` and a `Portal xxxxxxxx` name, computes
   `enrollmentNonce` for kind `portal`, and calls
   `POST /_relay/account/api/portal/start` with that nonce. The relay keeps an
   operation for ten minutes, bound to the page's browser cookie. The material
   waits in `sessionStorage`, so it survives the Google redirect.
2. The sign-in carries `?portal=<operationId>`, which binds the WebAuthn
   challenge or the Google nonce exactly as in Enrollment step 2. Creating an
   account and changing sign-in methods never carry it.
3. When the person opens a gateway, the page calls
   `POST /_relay/account/api/portal/handoff?portal=<operationId>` with that
   `gatewayId`. The relay requires the same browser cookie, a session for the
   account that made the proof, and a gateway bound to that account. It answers
   once with the relay attestation for that gateway, the `signInProof` and the
   gateway's `publicOrigin`, and forgets the operation.
4. The page navigates to `<publicOrigin>/portal/#account-signin=<base64url JSON>`:
   `{ v: 1, requestId, name, secret, privateKey (JWK), devicePublicKey, identityToken, proof }`.
   A fragment is never sent to a server. The portal takes it out of the address
   bar before anything else runs, imports the key as this origin's
   non-extractable device key (replacing any earlier one), and continues at
   Enrollment step 4 with `identityToken` and `proof` inline.

From there the gateway decides as for any request. The sign-in was made on the
relay's page, so it is held with a comparison code; on the gateway's own origin
the portal's held screen offers "Approve with your passkey", which approves this
browser's request with a passkey confirmed on the gateway. If any step is
unavailable (no WebCrypto, blocked storage, a refused start or handoff, a gateway
without automatic enrollment), the portal asks for its own sign-in as before.

The handoff is single use and the proof is at most ten minutes old, the same
limit the gateway applies. The private key does cross from the relay's origin to
the gateway's in the fragment, so for those few seconds it is extractable where
the portal's own key never is. That adds nothing to what the relay page can
already do: as Limits of automatic mode says, the page computes the nonce, so a
compromised relay could bind the sign-in to any key it likes without this flow.
Whoever reads the fragment could join as that browser, which is why it leaves
the address bar at once, is never logged or stored, and is sent only to the
gateway's `/devices/account/*` routes. Everything in it names one request, and
the proof expires with the ten-minute window.

## Chrome extension sign-in

The extension uses the same Google and passkey account page as desktop sign-in,
with `kind: "browser"` and a fixed Chrome Identity callback instead of a loopback
listener. `POST /_relay/v3/desktop/start` accepts `redirectUrl` only in the exact
form `https://<extension-id>.chromiumapp.org/omnesis/callback`, where the extension
id is 32 letters in `a`–`p`. Desktop kinds accept no redirect; browser requests
accept no loopback port. A request carrying an extension Origin must name the
same extension in its callback. An extension Origin can never redeem or cancel
a CLI or collector operation, or another extension's operation.

After a fresh Google or passkey sign-in and explicit continuation, the account
page redirects to that callback with `operationId` and a one-use `completion`.
Chrome hands the callback to the extension that launched the authentication
flow. Redemption needs the native ticket, PKCE verifier and that completion.
Unlike desktop loopback sign-in, extension redemption never falls back to
discovery after the grace period without the callback. A connect-code launch
cannot deliver an extension completion and cannot redeem the operation.

The extension discovers gateways using only the short-lived account discovery
credential. Its data connection uses the browser's HTTPS validation, as manual
extension pairing does; browser APIs do not expose the peer certificate for
native certificate pinning. It must not advertise native pinned-TLS guarantees.
The gateway always holds browser account enrollment for independent owner
approval, including when a submitted proof would otherwise qualify for
automatic enrollment. Approval grants only the browser default `write:web`
scope, never portal or account administration. The extension still requests
page-capture host permission separately, after approval and code confirmation,
on a capture setup screen with the profile name and disclosure. Initial sign-in
requests access only to the relay host; gateway selection requests access only
to that gateway host. Neither connection grant registers capture scripts or
permits capture before the broad HTTPS grant and a committed credential.
Direct pairing codes remain available
for gateways without a linked Omnesis account.

## Connecting without a browser

`POST /_relay/v3/desktop/start` returns `connectUrl` and a short `code`. A machine
that cannot open a browser prints both. A relay with
`OMNESIS_CLOUD_RELAY_CONNECT_SHORT_URL` set also returns it as `connectShortUrl`,
which is printed in place of `connectUrl` and never fetched. `/_relay/connect` takes the code, shows the
machine's name, and continues to the normal sign-in page. A code can be typed on
any machine, so an operation reached through it never returns `signInProof` and
never redirects to a loopback: the device always waits for approval on the
owner's phone or another paired device, which the CLI, the relay page and its
completion page say. The CLI asks for the six-digit code shown on the approving
device or trusted gateway terminal, including over SSH and with a publicly logged
certificate. Only a matching comparison and gateway approval let it redeem a credential.

## Connecting a gateway

`POST /_relay/v3/signup/start` is signed by the gateway's owner key and returns
`authorizeUrl`, `connectUrl`, `code`. After sign-in, subject to the relay's
sign-up policy (`closed`, `invite`, `open`; set by
`OMNESIS_CLOUD_RELAY_SIGNUP_POLICY` or, while the relay runs, a sign-up flag;
see `packages/cloud-relay/README.md`), which decides only whether a new account
may be created,
`POST /_relay/v3/signup/poll` returns an enrollment invitation and sign-in proof.
The gateway registers with the invitation, then `POST /_relay/v3/signup/link`
binds the account using its new owner session.

A portal that opens the sign-in link in a window of its own, by script, adds
`window=portal` to it (`SIGNUP_WINDOW_MARKER`). The Continue press carries it to
the operation, and the finished sign-up then ends on
`/_relay/v3/signup/complete#opened-by-portal`, whose page closes its window
when it has that fragment. The marker decides nothing else: only that one value
is accepted (any other makes the link invalid), it is never reflected into a
page, it does not change where the sign-up goes, and a browser closes only a
window a script opened, so a link that carries it anywhere else leaves the page
as it is.

On the relay's page, signing in (or creating the account) does not connect the
gateway by itself, for a signup or an owner link alike: the page shows the
gateway's name and code and connects it only when the person presses "Connect
this gateway". Whoever started the request chose that name, so the press is the
person's confirmation that it is theirs. Pairing a browser from a gateway's own
portal still goes on by itself after sign-in.

Under `invite`, creating an account needs an invite: a token the relay's
operator signed offline with an Ed25519 key whose public half the relay holds
(`OMNESIS_CLOUD_RELAY_INVITE_KEYS`; `packages/cloud-relay/README.md` gives the
format). The person receives it as a link to the relay's `/invite` page and
pastes it on their gateway, which sends it beside its signed start request. The
relay checks the invite before anyone is sent to sign in, refusing a bad one
with `invite-invalid`, `invite-expired` or `invite-used`, and records it as used
in the transaction that creates the account, so an invite creates at most one
account, with a passkey or with Google. Without an invite the page offers only
signing in to an account that exists, which may connect any number of gateways.

A person who chose to create an account may still sign in with one they already
have (the page lets them switch, and a Google sign-in with an account signs in to
it). The invite is then not used. A browser already signed in to an account is
offered "Create with a passkey" too: creating an account for a sign-up rests on
the gateway's admission alone, and the new account's session replaces the old. A gateway that sends
`omnesis-signup-features: account-created` with its poll gets `accountCreated` on
the approval, true only when that sign-in created the account; the relay adds the
field only when asked, because older gateways parse the approval strictly. The
gateway reports `connect.existingAccount` once linked, and the portal and CLI say
the invite wasn't used. Whichever says it first acknowledges it with
`POST /admin/cloud-relay/connect/acknowledge` (the portal once the notice has been
in view for a few seconds, the CLI once it has printed it), and the status drops
the field, so it is said once.

`POST /admin/cloud-relay/connect` refuses a gateway already linked to an account
(`already-connected`); it is unlinked first. Connecting reserves the hosted name
and saves the configuration before the sign-in, so a connection that stops there
leaves a gateway that never registered. Until the relay first accepts its
registration (recorded in `cloud-relay/registered.json`), its status reports no
address and `publicOrigin()` is empty, so the reserved name is offered to no
agent, OAuth resource or MCP setting, and `unfinished` says why it stopped.
Connecting again continues with the same name; `POST /admin/cloud-relay/start-over`
(`omnesis cloud start-over`) discards the configuration, owner key and anything
the attempt left, and is refused once the gateway has registered.

Asked again while a connection still waits for its sign-in, `connect` carries on
with it when nothing changed. Asked for another choice (`intent`) or another
invite, it cancels the relay's operation and starts a new one with them, keeping
the reserved name: the relay's operation names the choice and invite it was
started with, so carrying on would sign in without the invite, and the gateway
could not say afterwards that an invite went unused. Past the sign-in
(registering, linking) it always carries on.

The relay says before anyone signs in whether an invite is needed:
`GET /_relay/v3/signup/access` (public, no parameters) answers
`{"signup":{"inviteOnly":true}}` under `invite` and `{}` under any other policy.
It is a separate path because gateways parse `/_relay/v2/config` strictly. A
gateway that is not linked to an account reads it when its owner opens
Settings → Omnesis account or Connectivity (or runs `omnesis cloud status` or
`connect`): those status reads carry `?signup=1`, and no other read of `GET
/admin/cloud-relay` reaches the relay. It asks at most every ten minutes;
unknown fields are ignored. `POST /_relay/v3/signup/invite` checks an invite
without using it, for the gateway before it starts connecting and for the
relay's own invite page.

### Accounts are created on purpose

Signing in never creates an Omnesis account. One is created only while connecting a
gateway, and only when the person chose to create it:

- The portal and the apps offer "Create an Omnesis account" and "I already have
  one". `POST /admin/cloud-relay/connect` carries that as `intent` (`create`,
  `existing`), and `signup/start` passes it on unsigned: it only picks the page's
  first view, and the person can switch there (`POST /_relay/account/api/intent`).
- In `existing` mode, and on every other sign-in (the account page, device and
  browser pairing, desktop sign-in), a verified sign-in that no account uses ends
  with "There's no Omnesis account for this sign-in" and creates nothing.
- Creation records when it happened and the terms version in force
  (`omnesis_account_consents`; `none` until account terms exist).
- After a successful sign-in the page goes on by itself. There is no separate
  "connect" step to press.

A gateway holds one account it created. It may create another once it is no
longer connected to that one. The earlier account is then deleted if no gateway
uses it, and kept if another still does.

Disconnecting a gateway (`POST /admin/cloud-relay/account/unlink`, the portal's and
apps' "Unlink this gateway") is complete. The gateway leaves its account and
can no longer be reached through the relay: the relay removes its link, owner
row, binding, recovery receipt and DNS challenge leases and closes its tunnel
(`POST /_relay/v3/account-browser/unlink`, signed in as the gateway's owner key).
The account stays, with its other gateways, even if it has none left.

On the gateway, remote access goes off and the account link, trusted sign-ins,
relay session, invitation and recovery receipt are removed (the enrollment policy
and refused sign-ins stay for the next link, see Trusted sign-ins), so
its status is that of a gateway with no account and no registration and the
portal offers "Enroll this gateway in your Omnesis Account". What it keeps is its
own: the gateway id, the owner key, the public certificate and that
certificate's key. Devices that joined by signing in pinned that key and reach
the gateway at home under its public name, so the listener keeps answering for
that name with that certificate, across restarts and after the certificate
expires; nothing renews it while the gateway is not connected. Devices already
paired therefore stay paired and keep working on the home network. Connecting
again, to the same account or another, registers the same id and key, so the
gateway gets its address back and those devices work through the relay again
without pairing anew.

The local disconnect never waits for the relay. The gateway records the request
in `<config>/cloud-relay/release.json`, keeps its session to prove itself once
more, and asks the relay to drop it: at once, then every fifteen minutes and at
each start, until the relay has (or answers that it no longer knows the gateway),
and for at most thirty days. Until then the account page may still list the
gateway, which routes nowhere, and the gateway cannot be turned on again: it
must be out of its old account before it registers under the same id.

On the relay a hosted name whose registration was removed stops routing and
stays held for the gateway it was granted to, by a digest of that gateway's id
in place of the id. The label is forty bits of a hash and can be ground, and
that gateway's devices still know the address, so no other gateway is given it;
the same gateway, presenting the same id, gets it back.

### Unlinking a gateway on the account page

The account page lists the account's gateways, each with a green "Online" or grey
"Offline" dot: whether the relay holds a live tunnel for it right now. The same
`online` boolean is on every entry of `/_relay/v3/gateways`, which the apps'
gateway chooser shows. It is a display hint only and decides nothing. The page
reads it again when its tab is shown again; nothing polls.

Each row's "Unlink" opens an in-page question that says nothing on the gateway is
deleted and that it must be connected again to be reached from outside the home
network. Unlinking needs the same fresh sign-in as removing a sign-in method: a
passkey confirmation that unlinks right away, or, for an account without a passkey,
a Google confirmation after which "Unlink gateway" is one press away.
`POST /_relay/account/api/gateways/unlink` names the account the page showed and the
gateway id, is refused for any other account, and answers 404 for a gateway that is
not in it.

The relay then does what a gateway's own disconnect does: it removes the link,
owner row, binding and recovery receipt, holds the hosted name for that gateway by
digest, ends its DNS challenge leases and closes its tunnel. It also records the
digest of the gateway id in `relay_removed_gateways`, until that gateway registers
again, so that its next proven registration is answered `410` with
`{"error":"gateway-removed"}` rather than the bare `410` of a deleted account. A
running gateway hears it as soon as its tunnel reconnects, and one that was off at
its next start. Either does locally what a disconnect does and its status carries
`notice: "gateway-removed"` until it connects again or restarts, so the portal says
it was unlinked and offers the usual way to connect it.

### Deleting an account

A person deletes their account on the relay's account page (`/_relay/account`,
"Delete account" in its "more options" menu). The page says what will happen and asks for the
same fresh sign-in that removing a sign-in method needs, so a session cookie
alone deletes nothing; the confirmation itself deletes nothing either, and the
deletion is a last, separate press. `POST /_relay/account/api/delete` names the
account the page showed and is refused for any other.

One transaction removes the account, its sign-in methods, sessions, consent and
gateway links, and for every gateway connected to it what a disconnect removes.
The live tunnels of those gateways are closed and their DNS challenge leases
ended. Nothing remembers that the account existed, so the same person creates a
new one only as anyone would: from a gateway, if the relay's signup policy still
admits them.

A gateway learns it from the relay's answer to its own proven keys. Its session
is refused with 401, so it registers again; the relay finds no registration for
its id and no invitation and answers `410` to `/_relay/v2/key/complete`. A
gateway that was registered before (`GatewayUnregistered`) then does locally
what a disconnect does, with nothing left to ask the relay, and its status
carries `notice: "account-deleted"` until it connects again or restarts. A
gateway that was offline gets the same answer at its next start or hourly
registration. Only that answer does this: an unreachable relay, a timeout, a
5xx, or any other refusal leaves the link and the registration in place and is
retried, and the answer arrives over the relay's TLS, so nobody between the
gateway and the relay can forge it. It is the relay making a gateway stricter,
which the first rule allows.

A relay run with a recovery policy (`OMNESIS_CLOUD_RELAY_RECOVERY_*`) admits a
new gateway only with an operator-signed receipt, which this flow cannot obtain,
so every signup ends in `enrollment-refused`. Run a self-serve relay without
one. The relay logs the reason for each refused registration.

## Limits of automatic mode

Automatic is the default: a gateway linked to an account joins confirmed sign-ins
without asking until its owner switches to `ask`. A device that joins this way has
the same access as one paired by hand, from the first moment: there is no waiting
period. Whoever takes over a confirmed sign-in (the owner's passkey, or the Google
account in an official app) can therefore join and act as the owner until removed;
the join notification sent to the owner's other devices is what brings it to their
attention.

What a compromised relay can no longer do:

- Steer an owner's sign-in on a page it serves (account page, desktop or portal
  handoff, link, signup) to a device key of its choosing and have it join: such a
  sign-in is held, even for a confirmed passkey and under `automatic`.
- Pin its own sign-in at link time, have a hostile page mint an endorsement or a
  countersignature, or list a sign-in of its own when a gateway builds a
  confirmation's countersigned list: those become suggestions, never trusted. Confirming a passkey
  checks the assertion against the key the relay lists, so a substituted key only
  makes confirmation fail.
- Choose the gateway's origin: the gateway derives its hosted name from its id and
  the relay host, and refuses `gateway-passkey` trust when the saved public origin
  is anything else.
- Stockpile assertions: a `gateway-passkey` challenge is one-use, issued by the
  gateway, and lives three minutes; the confirmed passkey's signature counter is
  kept.
- Add a device with an admin session it rides on: approving, minting a code or a
  token and choosing `automatic` through the relay need the owner's passkey on the
  gateway's page for that one action (step-up).

What remains:

- The gateway's own page is only as trustworthy as its certificate. While only the
  gateway can obtain a certificate for its hosted name, the relay cannot serve that
  page. Whoever can get one (a party that can write the DNS zone or pass another
  validation method for the name) can impersonate it. When the certificate monitor
  sees such a certificate, the incident hold also refuses every assertion made on
  the gateway's page (no confirmation, join or approval there) until the owner
  acknowledges it; certificate isolation addresses the rest separately.
- Any script running on the gateway's origin (for example a third-party widget
  origin the portal allows) can ask the owner's passkey for an assertion.
- A link to the public approval page can be sent by anyone who holds a request,
  including a relay: it shows the request's code and time and asks the owner to
  approve only what they started. A portal's request also needs that browser's own
  device key, so a link cannot get another browser's request approved there.
- A gateway on a custom domain has no shared passkey origin (the RP ID is the
  relay's host): only Android-app passkeys and an official app's Google sign-ins
  can be confirmed there, by approving a held request.
- An owner with several gateways confirms once on each.
- The relay can deny service, for example by refusing to list a passkey, which
  only makes confirmation or approval fail.

A sign-in in the iOS app presents the relay's own origin, so it is held like a
relay page's until the owner approves it on the gateway's page, which the app
opens for its held request when it recognised the gateway without the relay. A
compromised relay can also send a new device to a gateway of its own, with a valid
certificate for a name that is not the owner's gateway's. The certificate monitor
does not see it (it watches the owner's gateway's name) and `ask` does not apply
(the owner's gateway never sees the request). The apps therefore join by
themselves only a gateway whose key they already pin, and otherwise wait for a
person to compare the code on a device they already use (see "Which gateway a new
device trusts"). The CLI and collector always request approval and require a code
comparison through an independently trusted device or gateway terminal before continuing.

Operators who want a person to approve every device switch to `ask`, in the
Omnesis account settings of the portal or the iOS and Android apps, or with
`omnesis cloud policy ask` (or `omnesis cloud connect --ask-first`).
