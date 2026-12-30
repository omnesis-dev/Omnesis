// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export const en = {
  // OAuth callback
  "oauth.callback.headingSuccess": "Sign-in received",
  "oauth.callback.headingCancelled": "Sign-in cancelled",
  "oauth.callback.headingError": "The sign-in did not finish",
  "oauth.callback.title": "{heading} — Omnesis",
  "oauth.callback.closeWindow": "You can close this page and go back to Omnesis.",
  "oauth.callback.error.access_denied": "Nothing was connected.",
  "oauth.callback.error.invalid_request": "The OAuth provider rejected the request as malformed.",
  "oauth.callback.error.invalid_client": "The OAuth client credentials are misconfigured.",
  "oauth.callback.error.invalid_grant": "The authorization grant was rejected.",
  "oauth.callback.error.unauthorized_client":
    "The OAuth client is not authorized for this grant type.",
  "oauth.callback.error.unsupported_response_type":
    "The OAuth provider does not support the requested response type.",
  "oauth.callback.error.invalid_scope": "The requested scopes were rejected by the OAuth provider.",
  "oauth.callback.error.server_error": "The OAuth provider returned an internal error.",
  "oauth.callback.error.temporarily_unavailable": "The OAuth provider is temporarily unavailable.",
  "oauth.callback.error.generic":
    "The OAuth provider returned an error. Please retry from the Omnesis app.",
  "oauth.callback.missingState":
    "This page was opened without a sign-in. Start the sign-in from Omnesis.",
  "oauth.callback.missingCode":
    "The provider sent you back without finishing the sign-in. Start it again from Omnesis.",
  "oauth.callback.flowNotFound": "This sign-in has ended or expired. Start it again from Omnesis.",
  "oauth.callback.answeredOnCollector":
    "This sign-in is answered on the machine running the collector, not here.",
  "oauth.callback.alreadyUsed": "This sign-in was already received.",
  "oauth.callback.success": "Omnesis is finishing the sign-in.",
  "oauth.callback.deliveryFailed":
    "Omnesis could not pass this sign-in to the computer that runs the source. Try again from Omnesis.",

  // OAuth consent pages
  "oauth.consent.eyebrow": "Omnesis access request",
  "oauth.consent.title": "Authorize {clientName}",
  "oauth.consent.heading": "{clientName} wants to connect",
  "oauth.consent.intro":
    "{clientNameBold} is a client-reported name. Verify the destinations below before approving. This temporary authorization page is not paired as a device.",
  "oauth.consent.factResource": "MCP resource",
  "oauth.consent.factRedirects": "Redirects to",
  "oauth.consent.scanPrompt": "Scan with Omnesis on iPhone or Android",
  "oauth.consent.qrAria": "Scan to authorize in the Omnesis mobile app",
  "oauth.consent.qrFallback": "Open Omnesis and enter the authorization code shown below.",
  "oauth.consent.qrUnavailable": "QR unavailable. Enter the code instead.",
  "oauth.consent.codePrompt":
    "Or open an authenticated Omnesis Portal or mobile app and enter this code:",
  "oauth.consent.copyCodeAria": "Copy authorization code",
  "oauth.consent.stepsHint":
    "Omnesis then walks you through three steps: choose what this client may do, choose its data and privacy, then review and allow.",
  "oauth.consent.expiresStatus":
    "This request expires at {expiresAt}. You can approve it from {link}.",
  "oauth.consent.connectLinkText": "Portal Settings → Access → Connect an agent",
  "oauth.consent.state.approved.title": "Approved",
  "oauth.consent.state.approved.detail": "{clientName} can finish connecting.",
  "oauth.consent.state.denied.title": "Denied",
  "oauth.consent.state.denied.detail": "Nothing was shared.",
  "oauth.consent.state.expired.title": "Expired",
  "oauth.consent.state.expired.detail": "This authorization request expired.",
  "oauth.consent.state.done.title": "Done",
  "oauth.consent.state.done.detail": "You can close this page.",
  "oauth.consent.gone.title": "Authorization request unavailable",
  "oauth.consent.gone.heading": "This request is no longer available",
  "oauth.consent.gone.p1":
    "Authorization requests last ten minutes, and each is decided once. This one has either expired or already been approved or denied, so the link and its code will not work again.",
  "oauth.consent.gone.p2":
    "To connect this client, start the connection again from the client itself — it will show a fresh code — and approve that one from Omnesis on your phone or from {link}.",
  "oauth.consent.finished.title": "Connection finished",
  "oauth.consent.finished.heading": "The client has already finished connecting",
  "oauth.consent.finished.body": "You can close this window.",

  // Startup page
  "startup.docTitle": "Starting up · Omnesis",
  "startup.titleStarting": "Your gateway is starting up",
  "startup.subtitleStarting": "Your page will open automatically when ready.",
  "startup.titleFailed": "Your gateway could not start",
  "startup.subtitleFailed": "Check the gateway’s service logs for details.",
  "startup.phaseFailed": "Startup needs attention",
  "startup.summaryFailed": "This page will reconnect if the gateway restarts.",
  "startup.titleStopping": "Your gateway is stopping",
  "startup.subtitleStopping": "Closing services safely.",
  "startup.phaseStopping": "Stopping services",
  "startup.summaryStopping": "Waiting for the gateway to return.",
  "startup.phaseReady": "Ready",
  "startup.summaryReady": "Opening your page…",
  "startup.cardAria": "Gateway startup progress",
  "startup.phaseInitial": "Startup progress",
  "startup.stepsAria": "Startup steps",
  "startup.summaryConnecting": "Connecting to your gateway…",
  "startup.noscript":
    "Enable JavaScript to see live startup progress, then refresh to open your page.",
  "startup.state.pending": "Waiting",
  "startup.state.running": "In progress",
  "startup.state.succeeded": "Done",
  "startup.state.skipped": "Not needed",
  "startup.state.failed": "Failed",
  "startup.state.blocked": "Blocked",
  "startup.state.upNext": "Up next",
  "startup.elapsed": "{duration} elapsed",
  "startup.stepsComplete": "{completed} of {total} steps complete",
  "startup.stepsParallel": "{count} steps are running in parallel.",
  "startup.migrationsCommitted": "{completed} of {total} migrations committed",
  "startup.applyingMigration": " · applying migration {current}",
  "startup.reconnectingPhase": "Reconnecting to your gateway",
  "startup.reconnectingWithSnapshot":
    "Showing the last confirmed startup state. Waiting for a fresh update…",
  "startup.reconnectingWithoutSnapshot":
    "Waiting for the gateway’s startup progress. This page will reconnect automatically.",

  // Push notifications
  "push.deviceFallback": "A device",
  "push.kind.ios": "An iOS device",
  "push.kind.android": "An Android device",
  "push.kind.collector": "A collector",
  "push.kind.cli": "A command-line client",
  "push.kind.portal": "A browser",
  "push.pairing.joinedTitle": "New device connected",
  "push.pairing.joinedBody": "{device} connected to your gateway. Not you? Tap to remove it.",
  "push.pairing.requestTitle": "Is this you?",
  "push.pairing.requestBody": "{device} wants to connect to your gateway. Tap to review.",
  "push.certIncident.title": "Security check needed",
  "push.certIncident.body":
    "Omnesis found a certificate for your gateway that it did not request. New devices now wait for your approval. On the gateway, run omnesis cloud status for details.",
  "push.needsAuth.title": "Re-auth needed",
  "push.needsAuth.body": "Sign in again on {deviceName} to keep {principal} syncing.",
  "push.sourcePerm.fallbackSource": "Mobile source",
  "push.sourcePerm.fallbackDevice": "the affected device",
  "push.sourcePerm.fallbackLabel": "Permission access",
  "push.sourcePerm.fallbackImpact": "Data collection is degraded.",
  "push.sourcePerm.fallbackRemediation": "Open Omnesis to repair access.",
  "push.sourcePerm.staleTitle": "Source check overdue",
  "push.sourcePerm.staleBody":
    "No recent {sourceName} permission check has arrived from any contributing device. Open Omnesis on {deviceName} or another contributing device to verify background access. If a device no longer contributes this source, remove it from Paired devices.",
  "push.sourcePerm.title": "Source permission needs attention",
  "push.sourcePerm.body": "{sourceName} on {deviceName} — {label}: {impact} {remediation}",
  "push.sourceStopped.title": "A source has stopped",
  "push.sourceStopped.body":
    "Omnesis has not been able to check all of {sources} on {deviceName} for longer than usual. Newer data may be missing.",
  "push.sourceStopped.holdingBody":
    "Omnesis has not been able to check all of {sources} on {deviceName} for longer than usual. Waiting on it: {watches}.",
  "push.quietDevice.title": "Is {deviceName} still in use?",
  "push.quietDevice.body":
    "It has sent nothing for two weeks, and Omnesis still waits for it. Open it to let it catch up, or stop waiting for it in Sources.",
  "push.quietDevice.holdingBody":
    "It has sent nothing for two weeks, and Omnesis still waits for it. Waiting on it: {watches}. Open it to let it catch up, or stop waiting for it in Sources.",
  "push.privacy.title": "Privacy review needed",
  "push.privacy.body": "Open Omnesis to review a response.",
  "push.tailscale.waitingTitle": "Device waiting to join",
  "push.tailscale.waitingWhere": " on {machine}",
  "push.tailscale.waitingBody": "{name}{where} wants to join through Tailscale. Tap to review.",
  "push.tailscale.joinedTitle": "New device joined",
  "push.tailscale.joinedBody":
    "{name} joined your gateway through Tailscale. Not you? Remove it in Devices.",
} as const;

export type GatewayI18nKey = keyof typeof en;
