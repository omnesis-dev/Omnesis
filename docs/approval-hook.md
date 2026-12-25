<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright (c) 2026 Adrien Conrath -->

# Privacy approval hook

The owner can configure one HTTPS service to receive and decide every pending
privacy approval that an external agent's request creates: held Answer
disclosures, Watch requests (including those whose expected activity needs the
owner's attention), proposed changes to a Watch's instructions, and Claude
tasks an agent supplied for its Watch. Every such approval the portal or the
mobile apps show is delivered to the hook as well, and either side can decide
it; the first decision wins.
The hook does not approve devices (enrollment, held devices, gateway pairing
or Tailscale join requests) or grant agent access. It does not enable Watches
or bypass their Lab setting. Operator-created Watch bookkeeping rows are not
questions for the user and are not delivered.

## Trust and authority

**Enabling the hook sends proposed disclosures to the service before the user
has approved their release to the requesting agent.** Treat the service as a
trusted recipient of those details. It can submit decisions for every pending
privacy approval, across all agents and workflows. Neither a bearer credential
nor a signature proves which human approved something. The service must present
the exact disclosure, authenticate the deciding person, check their authority,
and protect the data and its own credentials.

With a registered public key, Omnesis verifies the recipient's possession of the
private key **before each sensitive delivery**, using a challenge without
disclosure data. It also verifies a separate signature on every decision.
Without a key, recipient authentication relies on HTTPS certificate validation
and the owner's choice of URL; decisions use the bearer credential alone.
The private key always stays with the service. Incoming approval events also
carry an HTTP message signature so the service can authenticate them before
display. Use a dedicated Ed25519 key for this
protocol, and never expose a generic signing oracle to untrusted callers.

The hook bearer cannot read the corpus, administer the gateway, or replace an
ordinary gateway token. Ordinary gateway tokens cannot submit hook callbacks.
The hook is disabled until configured. Delivery failure never decides an
approval or removes it from the app.

## Owner configuration

In the portal, open **Settings → Access**, then choose **Configure hook** in
the page header. The configuration page is
`/portal/settings/access/approval-hook`. The iPhone and Android apps offer the
same settings under **Settings → Policies → Approval hook**, over an HTTPS
connection to the gateway. Enter the service's HTTPS webhook URL,
then choose bearer-only authentication or bearer plus a signature. For signed
mode, paste the service's PEM-encoded Ed25519 public key. Its private key stays
with the service.

Read the trust notice before saving: the service receives proposed disclosures
before the user decides and can decide every pending privacy approval. Its
callback credential identifies the service, which must present the exact review
and verify the deciding person's identity and authority.

Saving shows a newly generated callback bearer credential **once**. Copy it and
transfer it securely to the service before leaving the page; reloading settings
cannot recover it. The same bearer is required in both authentication modes.
After storing it, choose **I’ve saved the credential** to return to the saved
configuration summary. That summary shows the URL and mode without revealing
the credential. Choose **Edit configuration** to change the URL, authentication
mode or public key; **Cancel** discards the draft. The current configuration
and credential remain active until a replacement is confirmed and saved.

Use the page to rotate the credential if it was lost or exposed. Rotation shows
a replacement once and invalidates the old credential and pending event
receipts; your service must use the replacement and the redelivered context.
Saving replacement URL or key settings also generates a new credential. Disable
the hook to stop deliveries and revoke callback authority. The app's approvals
remain available. Neither disabling nor rotation undoes disclosures already
sent or decisions already made. Changes take effect without a gateway restart.

The same settings are available through the gateway's HTTPS API with an
owner/admin credential. Portal sessions also require their normal CSRF header.
The existing passkey step-up rules apply to configuration and credential
rotation, including changes made from the settings page. Use the gateway's
trusted CA where needed; do not disable TLS verification.

```http
PUT /admin/privacy/approval-hook
Authorization: Bearer <owner-admin-token>
Content-Type: application/json

{"url":"https://approvals.example.org/omnesis"}
```

For signed mode, add `publicKey`, a PEM-encoded Ed25519 public key (SPKI,
`-----BEGIN PUBLIC KEY-----`). Generate the key pair in the service; send only
the public key to Omnesis. For example, generate it with Node's
`generateKeyPairSync('ed25519')` and export the public key using
`publicKey.export({type:'spki',format:'pem'})`.

The response contains `enabled`, `url`, `publicKey` (null in bearer mode), and
a newly generated `bearerToken`. Transfer that token securely to the service;
it is returned only when configuring or rotating. `GET /admin/privacy/approval-hook`
returns settings without the credential. Replacing configuration generates a
new credential and invalidates the old credential and outstanding event receipts.

`POST /admin/privacy/approval-hook/rotate` returns a replacement bearer token.
Pending approvals are delivered again with new receipts. `DELETE
/admin/privacy/approval-hook` disables delivery and revokes callbacks, including
after restart. Already admitted decisions finish before rotation/revocation
returns. Revocation cannot undo data already sent or decisions already made.

Settings and a hash of the credential live in `privacy-approval-hook.json` in
the gateway configuration directory, with file mode 0600. Protect this directory
and its backups. There is no plaintext bearer token in that file. Backups include
the hook configuration, including a disabled hook's revocation state. Restoring
a backup restores its hook authority; rotate or delete it if its credential
should no longer be trusted. The hash also serves as the webhook authentication
key; protect it as secret material. Configuration takes effect without restarting the gateway.

## Recipient proof in signed mode

Before sending each approval, the gateway POSTs to the configured URL:

```json
{
  "version": 1,
  "type": "approval-hook.challenge",
  "challenge": "<fresh-base64url-nonce>",
  "expiresAt": 1800000060000
}
```

There is no approval ID, requester identity, question, or disclosure in this
request. The service returns a successful HTTP response with an Ed25519
[HTTP Message Signature (RFC 9421)](https://www.rfc-editor.org/rfc/rfc9421.html).
The gateway ignores the response body. This profile uses these exact components,
label and ordered parameters (timestamps here are Unix **seconds**):

```http
HTTP/1.1 204 No Content
Signature-Input: omnesis=("@status" "@method";req "@target-uri";req);created=1800000000;expires=1800000060;nonce="<challenge>";alg="ed25519";tag="omnesis-approval-recipient"
Signature: omnesis=:<base64-signature>:
```

The signature base for that response is the following UTF-8 text, with LF between
lines and no trailing newline:

```text
"@status": 204
"@method";req: POST
"@target-uri";req: https://approvals.example.org/omnesis
"@signature-params": ("@status" "@method";req "@target-uri";req);created=1800000000;expires=1800000060;nonce="<challenge>";alg="ed25519";tag="omnesis-approval-recipient"
```

The `;req` components bind the response to its request. Use the canonical URL
returned by the settings API. Check the purpose, version, expected URL and
challenge expiry before signing. Echo the fresh challenge in `nonce`, and set
`created`/`expires` to a current validity interval of at most 60 seconds.
Challenges contain 32 random bytes and expire after 60 seconds. The gateway
checks the response before sending any proposed disclosure and never follows
redirects. Invalid, missing, late or unavailable proof prevents disclosure
delivery. No recipient challenge is sent in bearer-only mode.

## Receiving an approval

The gateway POSTs JSON to the same configured URL:

```json
{
  "version": 1,
  "type": "approval.pending",
  "kind": "answer",
  "approvalId": "approval-example",
  "expiresAt": 1800000600000,
  "review": {
    "title": "Share this answer with Research agent?",
    "text": "<complete plain-text review supplied by Omnesis>"
  },
  "disclosure": {},
  "disclosureDigest": "<sha256-hex>",
  "receipt": "<opaque-receipt>",
  "decisionContext": {
    "kind": "answer",
    "approvalId": "approval-example",
    "expiresAt": 1800000600000,
    "disclosureDigest": "<sha256-hex>",
    "receipt": "<opaque-receipt>"
  }
}
```

The service-facing contract is generic. Display `review.title` and the complete
`review.text` as literal text, offer **Approve** and **Decline**, and save
`decisionContext` without interpreting it. When the person decides, copy that
context into the callback and add `decision` and `timestamp`. Do not branch on
`kind`, maintain a list of approval kinds, or construct a different UI for each
kind. Future approval types can use the same version-1 envelope and binary
decision path without changing the service. Ignore additive envelope fields;
reject unsupported envelope versions or event types rather than guessing.

`kind` and structured `disclosure` are diagnostic information; a receiver does
not need to understand them to present and decide an approval. The gateway's
digest binds both the complete review text and its structured disclosure. For `answer`
it includes the requesting `externalAgent`, `workflowName`, `workflowPurpose`,
`question`, exact `candidateAnswer`, `candidateCitations`, and privacy `review`.
Its review text reads in the order a person decides: the question, why Omnesis
holds the answer, the answer, then every source whose title, date and links are
shared with it. Other reviews end with every field of the disclosure by name.
For `subscription`, it includes the requesting integration and workflow,
condition, reaction, expiry and revision, plus disclosure categories, privacy
review and a snapshot binding the approval to its grant material. A Watch
approval authorizes that standing condition/reaction and its stated disclosure
limits; individual future answers still pass their own privacy review.
Its review also states the Watch's expected activity in the app's words and,
when the app marks the request as needing the owner, why: the rate is unknown,
above the automatic approval limit, or could exceed that limit had the older
document revisions the replay could not read all matched. The hook can approve
these requests like any other.
For `watch-task`, the review names the requesting connection, the Watch and the
Claude task the agent supplied. Approving confirms the task, so the Watch's
firings are delivered to it and the connection the agent named may ask about
them; declining removes the task and the Watch keeps running without it. It is
delivered whether or not the Watch request itself is still pending.
For `watch-instructions`, the review contains the current and proposed
instructions, the requesting connection and the Watch context. Approving adopts
the proposed version; declining keeps the current version.

`expiresAt` is Unix milliseconds, or `null` when the underlying approval has no
expiry. Instruction changes inherit any deadline on their Watch or connection.
They become unavailable if replaced, removed or no longer authorized. A null
deadline never removes callback freshness or signature checks.

Display the complete decision surface, including citations and scope limits;
do not summarize away information the user must approve. An absent legacy
candidate snapshot cannot authorize a release. Treat requester names, reasons
and content as untrusted text: escape them in HTML and prevent mention or
command injection in chat integrations.

Authenticate the incoming event before presenting it. Every approval event uses
RFC 9421 headers with the same method/target/content-digest component order as
decision requests, but with `alg="hmac-sha256"` and
`tag="omnesis-approval-event"`. The signature `nonce` is the event receipt; the
validity interval is at most five minutes and never extends past a finite
approval deadline. The HMAC key is the 32 bytes of SHA-256 of the UTF-8 hook
bearer token (the digest bytes, not their hexadecimal text). For example:

```js
const deliveryKey = createHash("sha256").update(hookBearerToken, "utf8").digest();
const expected = createHmac("sha256", deliveryKey).update(signatureBase, "utf8").digest();
```

Reconstruct the standard signature base from the received HTTP method, actual
webhook URL, `Content-Digest` and `Signature-Input`. Verify its purpose, algorithm,
components, nonce, creation/expiry times and the SHA-256 digest of the **raw
request bytes**, then compare the HMAC in constant time. This applies in both
callback authentication modes. It authenticates the entire event, including
the generic text and opaque context, without interpreting any approval kind.
Use a standard HTTP signature implementation configured for this fixed profile.

Persist the authenticated event before acknowledging it with any 2xx response. Acknowledgment
means receipt only: the response body never decides the approval. The gateway
does not send its callback bearer to the webhook. HTTPS (and recipient proof
when configured) authenticates the recipient; the event signature authenticates
the sender. An incoming POST by itself is not proof of origin.

Delivery is best effort with bounded exponential retry while pending. The app
continues to work during outages. Delivery acknowledgments are held in memory;
gateway restart can redeliver pending approvals. Deduplicate on
`kind`, `approvalId`, and `disclosureDigest`. Changed disclosures get a new digest
and receipt: replace the old UI and require a fresh decision. Never retain a
previous approval for a new event. The receipt is opaque; do not generate it.
Bind each UI action to the saved context of the exact review displayed, rather
than looking up the latest context by approval ID when a button is pressed.
Authenticated redelivery after credential rotation may have the same review
digest but a new receipt: refresh the saved context without treating the event
as a new human decision.

## Learning that an approval was settled

When an approval the service acknowledged stops waiting, the gateway POSTs one
more event, so the service can take it off its screen:

```json
{
  "version": 1,
  "type": "approval.settled",
  "kind": "answer",
  "approvalId": "approval-example",
  "disclosureDigest": "<sha256-hex>",
  "receipt": "<receipt-of-the-delivered-event>",
  "status": "approved"
}
```

`status` is one of:

- `approved` or `denied`: decided, by this service, in an Omnesis app or in the
  agent's app;
- `expired`: its deadline passed;
- `replaced`: the request changed. The changed request has its own
  `approval.pending` event;
- `closed`: its record is gone, because it was withdrawn or because a decision
  removes it (Watch instructions and Claude tasks).

Match it to a saved event by `kind`, `approvalId` and `disclosureDigest`, and
ignore one that matches nothing. It names no agent, question or content, so in
signed mode no recipient challenge precedes it. It carries the same HTTP message
signature as an approval event; authenticate it the same way before acting on it.

The notice is a courtesy: no decision depends on it, and a later callback still
returns the authoritative outcome. It arrives within seconds of the change. It is
retried a few times if the service cannot be reached or answers with a 5xx
status; any other response ends it, so a service that does not handle this event
type can refuse it. A gateway restart, or replacing or rotating the hook, can drop
a pending notice.

## Submitting a decision

After authenticating the human, POST to the gateway's HTTPS address:

```http
POST /privacy/approval-hook/decisions
Authorization: Bearer <hook-bearer-token>
Content-Type: application/json
```

```json
{
  "kind": "answer",
  "approvalId": "approval-example",
  "expiresAt": 1800000600000,
  "disclosureDigest": "<copy-from-event>",
  "receipt": "<copy-from-event>",
  "decision": "approve",
  "timestamp": 1800000000000
}
```

Use `approve` or `deny` and UTF-8 JSON without a byte order mark. Copy
`decisionContext` unchanged, then add the decision and a fresh timestamp:

```js
const body = {
  ...savedEvent.decisionContext,
  decision: approved ? "approve" : "deny",
  timestamp: Date.now(),
};
```

All JSON timestamps are
Unix milliseconds. The decision timestamp must be within five minutes of the
gateway clock. Keep clocks synchronized.

In signed mode, add RFC 9421 `Signature-Input` and `Signature` headers, plus a
[Content-Digest (RFC 9530)](https://www.rfc-editor.org/rfc/rfc9530.html) header
containing the SHA-256 digest of the exact UTF-8 JSON request body. Do not add a
signature to the JSON body. This profile uses:

```http
Content-Digest: sha-256=:<base64-body-sha256>:
Signature-Input: omnesis=("@method" "@target-uri" "content-digest");created=1800000000;expires=1800000300;nonce="<receipt>";alg="ed25519";tag="omnesis-approval-decision"
Signature: omnesis=:<base64-signature>:
```

Use the event receipt as the signature `nonce`. Set a current signature validity
interval of at most 300 seconds. Sign the request's actual gateway URL, including
its scheme, host and path. The signature base is:

```text
"@method": POST
"@target-uri": https://gateway.example.org/privacy/approval-hook/decisions
"content-digest": sha-256=:<base64-body-sha256>:
"@signature-params": ("@method" "@target-uri" "content-digest");created=1800000000;expires=1800000300;nonce="<receipt>";alg="ed25519";tag="omnesis-approval-decision"
```

For the recipient-proof and decision profiles, sign the UTF-8 signature base using Ed25519, without a
prehash. With Node's `node:crypto`, use
`sign(null, Buffer.from(signatureBase, 'utf8'), privateKey).toString('base64')`
and put the resulting standard padded base64 value between the colons in
`Signature`. RFC metadata uses seconds; the JSON event and decision timestamps
use milliseconds. Follow the fixed component order, parameter order, signature
label, algorithm and purpose tags shown above. Omnesis accepts this bounded
profile rather than every optional RFC 9421 syntax or algorithm.
Signature creation times may be at most 30 seconds ahead of the gateway clock;
an expired signature is always refused.

The bearer remains mandatory in signed mode. A missing or invalid signature
returns 401 and decides nothing. The receipt binds the approval, expiry and
disclosure to this hook credential; the decision signature additionally binds
the HTTP method, target URL, entire decision body and signature validity interval.
The gateway rechecks the current disclosure and
uses the same atomic resolver as the app, including expiry, revision, policy,
and disclosure guards.

Success returns `{"status":"resolved","approvalId":"..."}`. A retry or
decision after the app already won returns `already_resolved`; this confirms
no change was made, not that the submitted decision won. The callback returns
no answer or corpus data. Expired/unavailable approvals return 410, changed
disclosures return 409, and invalid authentication returns 401. Other existing
domain guards may also refuse the decision. Instruction-change and Claude-task
rows are cleared after a decision, so retries can return 410 instead of
`already_resolved`; they never apply a second change. Never treat a failed callback as
approval. Return to the app or wait for a fresh event.

Retry a callback on transport failure. If its timestamp has aged, use a fresh
timestamp and signature for the same event. Replays cannot change a resolved
approval; app/callback races have one winner. Expiry prevents late decisions,
and an old receipt cannot approve a changed disclosure or survive credential
rotation. There is no reusable grant to approve future unrelated disclosures.

## Adding a gateway approval type

Implement an `ApprovalHookAdapter` and register it in the gateway's adapter list.
Its `list` and `get` methods project existing canonical pending records; do not
copy them into a second queue. Supply a complete plain-text `review` that says
who is asking, why, what accepting changes or discloses, and what declining does.
Keep `disclosure` as the structured snapshot used to fence that review. The
protocol binds both to the receipt. Use a stable opaque kind and approval ID,
and report the canonical deadline, including `null` when there is none.
Private implementation details belong in the gateway-only, JSON-serializable
`guard`, not in the event or review. The protocol binds that guard into the
opaque digest without disclosing it. Recheck the original guard atomically in
the writer.

Map the fixed `approve`/`deny` decisions to the domain's existing resolver. The
writer must atomically recheck pending state, expiry, live authority, and every
mutable part of the reviewed scope before applying a decision. Replaced or
removed records must fail closed. Attribute the decision to the hook service,
not an asserted human identity. Add race, stale-review, expiry and retry tests.

No new service-facing schema, action names, endpoint or renderer is needed for
a new kind. Test it with a receiver that only displays `review` and echoes
`decisionContext`; the protocol suite includes an unfamiliar future kind for
this purpose.
