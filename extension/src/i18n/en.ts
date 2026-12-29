// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { PluralForms } from "@omnesis/core/i18n";

export const en = {
  // Safari popup
  "safari.brandSub": "Safari capture",
  "safari.thisSite": "This site",
  "safari.allSites": "All sites",
  "safari.pauseHour": "Pause for an hour",
  "safari.pauseOpen": "Pause until I resume",
  "safari.resume": "Resume capture",
  "safari.checking": "Checking…",
  "safari.unpairedHeadline": "Not connected yet",
  "safari.unpairedDetail":
    "Open the Omnesis app and pair it with your gateway. Pages you read in Safari are then saved to your index.",
  "safari.queuedWaiting": {
    one: "{count} page is waiting to be sent.",
    other: "{count} pages are waiting to be sent.",
  },
  "safari.lastSavedAt": "Last page saved at {time}.",
  "safari.waitingPolicyHeadline": "Waiting for your gateway",
  "safari.waitingPolicyDetail":
    "Nothing is captured until {gatewayHost} has sent its capture settings.",
  "safari.pausedHeadline": "Capture is paused",
  "safari.pausedUntil": "Resumes at {time}.",
  "safari.pausedIndefinite": "Paused until you resume it.",
  "safari.refusedHeadline": "Open the Omnesis app",
  "safari.refusedDetail":
    "Your gateway refused Safari's connection. Opening the app reconnects it; pages already read are kept on this device.",
  "safari.unreachableHeadline": "Can't reach your gateway",
  "safari.unreachableDetail":
    "Pages are kept on this device and sent when {gatewayHost} answers again.",
  "safari.siteExcludedHeadline": "This site is not captured",
  "safari.connectedTo": "Connected to {gatewayHost}.",
  "safari.blockedHeadline": "Not allowed on this site yet",
  "safari.blockedDetail":
    "Allow Omnesis for this website in Safari's page menu, then reload the page. Until then nothing here is read.",
  "safari.pageExcludedHeadline": "This page is not captured",
  "safari.sensitiveFieldDetail": "Pages with a password, code or card field are never read.",
  "safari.capturingHeadline": "Saving pages you read",
  "safari.includeSite": "Capture this site again",
  "safari.excludeSite": "Don't capture this site",
  "safari.appNoAnswer": "The Omnesis app did not answer.",

  // Chrome shared / HTML
  "chrome.brandSub": "Browser capture",
  "chrome.tellOmnesis": "Tell Omnesis",
  "chrome.tellOmnesisShortcutMissing":
    "Tell Omnesis · Assign a shortcut in chrome://extensions/shortcuts",
  "chrome.tellOmnesisShortcut": "Tell Omnesis · {shortcut}",
  "chrome.yes": "Yes",
  "chrome.no": "No",
  "chrome.checking": "checking…",
  "chrome.sourceFallback": "Source",
  "chrome.pageFallback": "Page",
  "chrome.noteFallback": "Note",
  "chrome.tryAgain": "Try again",
  "chrome.workerUnavailable": "background worker unavailable",
  "chrome.workerShortUnavailable": "worker unavailable",

  // Chrome badge & status presentation
  "chrome.badge.notPaired": "Omnesis — not paired",
  "chrome.badge.rejected": "Omnesis — pages rejected by the gateway{reason}. Re-pair to fix.",
  "chrome.badge.badScope":
    "Omnesis — pairing scope is outdated or unexpected; re-pair to use write:web only",
  "chrome.badge.missingHost":
    "Omnesis — HTTPS page access is missing; open Pairing settings to grant it",
  "chrome.badge.handoffDelayed":
    "Omnesis — capture handoff delayed; retrying while the page remains open",
  "chrome.badge.serverPaused": "Omnesis — collecting from this browser is paused in Omnesis",
  "chrome.badge.serverRemoved":
    "Omnesis — the Browser source was removed in Omnesis; re-pair to resume",
  "chrome.badge.retry": "Omnesis — upload retained for retry: {reason}",
  "chrome.badge.paused": "Omnesis — capture paused",
  "chrome.badge.unreachable": "Omnesis — gateway unreachable{queued}",
  "chrome.badge.unreachableQueued": "; {count} queued",
  "chrome.badge.degraded": "Omnesis — gateway check was inconclusive{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — waiting for the gateway's capture settings; nothing is captured yet",
  "chrome.badge.queueCorruption":
    "Omnesis — damaged pending uploads were discarded; new captures continue",
  "chrome.badge.queueOverflow":
    "Omnesis — local upload budget was reached; older pending data was discarded",
  "chrome.badge.failure": "Omnesis — an upload was discarded: {reason}",
  "chrome.badge.queued": {
    one: "Omnesis — {count} upload queued",
    other: "Omnesis — {count} uploads queued",
  },
  "chrome.badge.ready": "Omnesis — ready to capture",

  "chrome.warn.gatewayVersion":
    "This gateway ({gatewayVersion}) is behind this extension's capture requirements ({floor}). Update the gateway.",
  "chrome.warn.rejected":
    "Pages are being rejected by the gateway: {reason}. Re-pair this browser to refresh its token.",
  "chrome.warn.missingWriteScope": "token lacks the required write scope",
  "chrome.warn.badScope":
    "This browser's pairing has an outdated or unexpected scope instead of write:web only. Re-pair to fix.",
  "chrome.warn.missingHost":
    "Chrome is not allowing Omnesis to watch HTTPS pages. Open Pairing settings and grant HTTPS page access.",
  "chrome.warn.handoffDelayed":
    "Capture handoff is delayed. Omnesis is retrying; keep the page open.",
  "chrome.warn.serverPaused":
    "Collecting from this browser is paused in Omnesis. Resume the Browser source there to continue.",
  "chrome.warn.serverRemoved":
    "Omnesis stopped collecting from this browser — the Browser source was removed. Re-pair this browser to resume.",
  "chrome.warn.retryDoc":
    "Page upload failed: {reason}. The upload is retained and will retry automatically.",
  "chrome.warn.retryVisit":
    "Visit-analytics upload failed: {reason}. The upload is retained and will retry automatically.",
  "chrome.warn.unreachable":
    "Can't reach the gateway right now — captures are queued and will sync when it's back.",
  "chrome.warn.degraded":
    "The gateway answered, but its health check was inconclusive{reason}. Omnesis will check again automatically.",
  "chrome.warn.waitingPolicy":
    "Capture settings have not been loaded from the gateway yet. Nothing is captured until they are; Omnesis keeps trying.",
  "chrome.warn.queueCorruptionUnknown":
    "Stored pending uploads were damaged and had to be reset. New pages will continue syncing.",
  "chrome.warn.queueCorruptionCount": {
    one: "{count} damaged pending upload was discarded. New pages will continue syncing.",
    other: "{count} damaged pending uploads were discarded. New pages will continue syncing.",
  },
  "chrome.warn.queueOverflow":
    "The local upload budget was reached. {docs} and {visits} discarded; new captures continue.",
  "chrome.warn.queueOverflowDocs": {
    one: "{count} page upload was",
    other: "{count} page uploads were",
  },
  "chrome.warn.queueOverflowVisits": {
    one: "{count} visit-analytics upload was",
    other: "{count} visit-analytics uploads were",
  },
  "chrome.warn.failureDoc": {
    one: "{count} page upload was discarded: {reason}.",
    other: "{count} page uploads were discarded: {reason}.",
  },
  "chrome.warn.failureVisit": {
    one: "{count} visit-analytics upload was discarded: {reason}.",
    other: "{count} visit-analytics uploads were discarded: {reason}.",
  },

  // Chrome current page
  "chrome.page.excl.excluded-domain": "Excluded — this site is on your list",
  "chrome.page.excl.owned-domain": "Covered by another source",
  "chrome.page.excl.built-in-domain": "Mail, messaging or password site",
  "chrome.page.excl.skipped-path": "Sign-in, payment or credentials page",
  "chrome.page.excl.sensitive-field": "Password, code or card field on this page",
  "chrome.page.excl.gateway-host": "This is your Omnesis gateway",
  "chrome.page.excl.removed-page": "Deleted from your index",
  "chrome.page.excl.invalid-url": "Not eligible",
  "chrome.page.excl.paused": "Capture paused",
  "chrome.page.excl.no-policy": "Waiting for capture settings",
  "chrome.page.excl.unpaired": "Not paired",
  "chrome.page.excl.fallback": "Excluded by capture settings",
  "chrome.page.accessMissing": "Access not granted",
  "chrome.page.checkFailed": "Check failed",
  "chrome.page.unavailable": "Unavailable",
  "chrome.page.ineligible": "Not eligible",
  "chrome.page.watching": "Attached (5s dwell)",
  "chrome.page.checking": "Checking eligibility",
  "chrome.page.handoffDelayed": "Handoff delayed — retrying",
  "chrome.page.notAttached": "Not watched — reload page",
  "chrome.page.notAttachedWarn":
    "Omnesis is not watching this already-open page. Reload the page to attach capture.",

  // Chrome popup
  "chrome.popup.connectIntro":
    "Save the pages you read to your private index. Connect with a pairing code or your Omnesis account.",
  "chrome.popup.ackWarning": "Dismiss past-loss notice",
  "chrome.popup.connectBrowser": "Connect browser",
  "chrome.popup.settings": "Settings",
  "chrome.popup.reviewConnection": "Review connection",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "Pending uploads",
  "chrome.popup.labelCurrentPage": "Current page",
  "chrome.popup.labelLastSync": "Last page synced",
  "chrome.popup.connectionDetails": "Connection details",
  "chrome.popup.labelChecked": "Gateway checked",
  "chrome.popup.labelPaired": "Paired",
  "chrome.popup.labelScope": "Can index pages",
  "chrome.popup.excludeHint":
    "Excluded domains and pauses are shared by every browser paired to this gateway.",
  "chrome.popup.screenshotsLabel": "Save a screenshot of each page",
  "chrome.popup.screenshotsHint":
    "The visible part of the page, shared by every paired browser. Screenshots are not redacted like text; each is deleted with its page.",
  "chrome.popup.screenshotsNotAllowed":
    "Chrome has not allowed this browser to take screenshots yet.",
  "chrome.popup.allowScreenshots": "Allow screenshots",
  "chrome.popup.recentSummary": "Recently synced pages",
  "chrome.popup.justNow": "just now",
  "chrome.popup.minutesAgo": "{count}m ago",
  "chrome.popup.hoursAgo": "{count}h ago",
  "chrome.popup.daysAgo": "{count}d ago",
  "chrome.popup.resumesInMin": "resumes in {min}m",
  "chrome.popup.resumesInHr": "resumes in {hr}h{minPart}",
  "chrome.popup.controlFailedWarn":
    "The capture control did not reach the extension background worker. Reload the extension and try again.",
  "chrome.popup.stateControlFailed": "Control failed",
  "chrome.popup.checkFailedWarn":
    "The extension background check failed. Reload this extension from chrome://extensions.",
  "chrome.popup.stateCheckFailed": "Check failed",
  "chrome.popup.pausedAll": "Capture paused in every paired browser",
  "chrome.popup.pausedAllUntil": "Capture paused in every paired browser — {resumesIn}",
  "chrome.popup.resumeCapturing": "Resume capturing",
  "chrome.popup.pauseAllLabel": "Pause capture in every paired browser",
  "chrome.popup.pause1h": "1 hour",
  "chrome.popup.pause1d": "1 day",
  "chrome.popup.pauseIndef": "Until I resume",
  "chrome.popup.stateNotCapturing": "Not capturing",
  "chrome.popup.hostExcluded": "{host} is excluded.",
  "chrome.popup.excludeHost": "Exclude {host}",
  "chrome.popup.excludeFailed": "Could not exclude {host}: {error}",
  "chrome.popup.viaRelay": "through the Omnesis relay",
  "chrome.popup.stateUnpaired": "Not paired",
  "chrome.popup.statePaused": "Paused",
  "chrome.popup.stateNotSyncing": "Not syncing",
  "chrome.popup.stateSyncing": "Syncing",
  "chrome.popup.stateReady": "Ready",

  // Chrome options
  "chrome.options.docTitle": "Omnesis — Browser settings",
  "chrome.options.titlePaired": "Browser settings",
  "chrome.options.titleSetup": "Set up browser capture",
  "chrome.options.titleConnect": "Connect to Omnesis",
  "chrome.options.descPaired": "Manage this browser’s connection and capture settings.",
  "chrome.options.descSetup": "Choose a profile name and confirm what this browser may capture.",
  "chrome.options.descConnect":
    "Create a Browser extension pairing code in Settings → Devices on your gateway.",
  "chrome.options.tailscaleTitle": "Using Tailscale?",
  "chrome.options.tailscaleP1":
    "This looks like a Tailscale address. For a private gateway, install or open Tailscale on this computer and connect to the same Tailscale network as your gateway. Then try again with the same pairing code.",
  "chrome.options.tailscaleInstall": "Install Tailscale",
  "chrome.options.tailscaleP2":
    "If it still fails, check that the gateway is online and that Chrome trusts its HTTPS certificate.",
  "chrome.options.connectedToPrefix": "Connected to ",
  "chrome.options.captureOnly": "Browser capture only",
  "chrome.options.captureScopePrefix": "Capture scope: ",
  "chrome.options.chromeNotWatching": "Chrome is not allowing Omnesis to watch HTTPS pages.",
  "chrome.options.grantHttps": "Grant HTTPS page access",
  "chrome.options.unpair": "Unpair",
  "chrome.options.connectManualAria": "Connect with a pairing code",
  "chrome.options.wherePairingCode": "Where to get a pairing code",
  "chrome.options.wherePairingCodePrefix": "Create one in your gateway’s portal or run ",
  "chrome.options.gatewayUrlLabel": "Gateway URL",
  "chrome.options.gatewayUrlHint":
    "Use a browser-trusted HTTPS hostname. IP addresses and untrusted certificates are not supported.",
  "chrome.options.pairingCodeLabel": "Pairing code",
  "chrome.options.pairingCodePlaceholder": "10-character code",
  "chrome.options.continue": "Continue",
  "chrome.options.connectAccountAria": "Connect with an Omnesis account",
  "chrome.options.haveAccount": "Have an Omnesis account?",
  "chrome.options.accountHint": "Accounts are invite-only. Sign in with Google or a passkey.",
  "chrome.options.signIn": "Sign in to Omnesis",
  "chrome.options.chooseGateway": "Choose your gateway",
  "chrome.options.verifyDevicePrompt":
    "Open Omnesis on a device you already use and approve this browser only if its code matches:",
  "chrome.options.waitingApproval": "Waiting for your approval…",
  "chrome.options.codesMatch": "Codes match — continue",
  "chrome.options.cancelSignIn": "Cancel sign-in",
  "chrome.options.keepTabOpen": "Keep this tab open until setup is complete.",
  "chrome.options.profileNameTitle": "This Chrome profile’s name",
  "chrome.options.profileLabelInput": "Profile name",
  "chrome.options.profilePlaceholder": "Work Chrome",
  "chrome.options.profileHint":
    "Shown beside pages captured from this Chrome profile. Example: Work Chrome, Personal Chrome.",
  "chrome.options.profileMissing":
    "Add a name so Omnesis knows which Chrome profile captured each page.",
  "chrome.options.saveProfileName": "Save profile name",
  "chrome.options.disclosureTitle": "Browser capture",
  "chrome.options.disclosureP1":
    "Omnesis captures the readable content, URL and title of HTTPS pages you read, along with visit times, focused dwell time and this Chrome profile’s name. This can include pages you’re signed in to. Captures go only to the gateway you choose.",
  "chrome.options.disclosureP2":
    "Page screenshots are off unless enabled in Settings. When enabled, they save the visible part of each captured page without redaction.",
  "chrome.options.disclosureP3Prefix":
    "Incognito windows, sign-in pages and excluded sites are never captured. You can pause capture, exclude sites or unpair at any time.",
  "chrome.options.privacyPolicy": "Privacy policy",
  "chrome.options.storageSummary": "Storage and privacy",
  "chrome.options.storageBody":
    "Capture starts after a page stays focused for at least five seconds. Captures wait in a bounded local retry queue. The gateway credential, stable browser device ID, queue and recent delivery status are stored locally in this Chrome profile. Capture settings, including page screenshots, are stored on your gateway and shared by its paired browsers.",
  "chrome.options.captureConsent": "I understand and want to start browser capture.",
  "chrome.options.startCapturing": "Start capturing",
  "chrome.options.back": "Back",
  "chrome.options.unpairedAccessWarn":
    "Chrome page access is still granted, but capture is inactive while unpaired.",
  "chrome.options.removeHttpsAccess": "Remove HTTPS page access",
  "chrome.options.excludedSitesTitle": "Excluded sites",
  "chrome.options.excludedSitesDesc":
    "These sites are never captured. Subdomains are included, and exclusions apply to every browser connected to this gateway.",
  "chrome.options.addDomainLabel": "Add a domain",
  "chrome.options.exclusionPurge": "Also delete the pages already captured from this domain",
  "chrome.options.excludeDomainBtn": "Exclude domain",
  "chrome.options.exclusionsEmpty": "No domains excluded yet.",
  "chrome.options.exclusionsUnpaired":
    "Pair this browser to manage the exclusions shared by your paired browsers.",
  "chrome.options.exclusionsLoading": "Capture settings have not been loaded from the gateway yet.",
  "chrome.options.screenshotsTitle": "Page screenshots",
  "chrome.options.screenshotsDesc":
    "When this is on, every browser paired to your gateway also saves a screenshot of the visible part of each page it captures, and Omnesis shows it as the page's preview. Screenshots are not redacted the way captured text is: whatever the page shows on screen is in the image. A screenshot is deleted with its page. Off unless you turn it on. Chrome only lets an extension take screenshots with access to all sites, so turning this on asks Chrome for that in this browser; each other paired browser asks once, here.",
  "chrome.options.allowScreenshotsBrowser": "Allow screenshots in this browser",
  "chrome.options.setupGateway": "Gateway: {url}",
  "chrome.options.accountConsentError":
    "Read the capture disclosure and confirm you want to start browser capture.",
  "chrome.options.signInFailed": "Sign-in failed: {error}",
  "chrome.options.connectingGateway": "Connecting to {name}…",
  "chrome.options.approveBrowserInfo": "Approve this browser on a device you already use.",
  "chrome.options.approvedConfirmCode":
    "Approved. Confirm that this is the code you compared on your other device.",
  "chrome.options.confirmCodesMatched": "Confirm the codes matched to finish connecting.",
  "chrome.options.signInWindowInfo": "Sign in with Google or a passkey in the Omnesis window.",
  "chrome.options.noGatewaysError":
    "This account has no gateways. Connect your gateway to this Omnesis account, then try again.",
  "chrome.options.gatewayOnline": "Online",
  "chrome.options.gatewayOffline": "Offline",
  "chrome.options.chooseGatewayInfo": "Choose the gateway to connect this browser to.",
  "chrome.options.chooseCaptureSettings": "Choose your capture settings to finish connecting.",
  "chrome.options.couldNotContinue": "Could not continue: {error}",
  "chrome.options.enterPairingCode": "Enter the pairing code from your gateway.",
  "chrome.options.enterProfileName": "Enter this Chrome profile's name.",
  "chrome.options.profileNameTooLong": "Chrome profile name is too long.",
  "chrome.options.startingCapture": "Starting browser capture…",
  "chrome.options.pairedGrantBelow": "{warning}. Grant HTTPS page access below.",
  "chrome.options.pairedDone": "Paired. You can close this page.",
  "chrome.pairing.wrongKind":
    "This code is for another kind of device. In Omnesis, open Sources, add Web Pages to get a code for this browser, then enter that code here.",
  "chrome.options.couldNotStartCapture": "Could not start capture: {error}",
  "chrome.options.setupCancelled": "Connection setup cancelled. Choose how to connect again.",
  "chrome.options.couldNotLoadConnection": "Could not load connection settings: {error}",
  "chrome.options.profileSaved": "Chrome profile name saved.",
  "chrome.options.couldNotSaveProfile": "Could not save profile name: {error}",
  "chrome.options.unpairPermWarn":
    "Unpaired, but Chrome could not remove page access: {warning}. Remove it in the extension's site-access settings.",
  "chrome.options.unpairedOk": "Unpaired. The extension will stop pushing until you pair again.",
  "chrome.options.unpairFailed": "Unpair failed: {error}",
  "chrome.options.revokePermWarn":
    "Chrome could not remove page access: {warning}. Remove it in the extension's site-access settings.",
  "chrome.options.httpsRemoved": "HTTPS page access removed.",
  "chrome.options.couldNotRemoveAccess": "Could not remove page access: {error}",
  "chrome.options.httpsGranted":
    "HTTPS page access granted. Reload any already-open page to start watching it.",
  "chrome.options.couldNotGrantAccess": "Could not grant page access: {error}",
  "chrome.options.removeBtn": "Remove",
  "chrome.options.couldNotUpdateExclusions": "Could not update exclusions: {error}",
  "chrome.options.domainNoLongerExcluded": "{domain} is no longer excluded in any paired browser.",
  "chrome.options.invalidDomain": '"{value}" isn\'t a valid domain.',
  "chrome.options.domainExcludedPurged": {
    one: "{domain} is excluded in every paired browser; {count} captured page deleted.",
    other: "{domain} is excluded in every paired browser; {count} captured pages deleted.",
  },
  "chrome.options.domainExcluded": "{domain} is excluded in every paired browser.",
  "chrome.options.signInCancelled":
    "Sign-in cancelled. Close the sign-in window if it is still open.",
  "chrome.options.couldNotLoadSettings":
    "Could not load extension settings: {error}. Reload the extension and this page, then try again.",

  // Chrome options actions & screenshots
  "chrome.actions.couldNotSavePairing": "the extension could not save the pairing",
  "chrome.actions.couldNotSaveProfile": "the extension could not save the profile name",
  "chrome.actions.couldNotActivateCapture": "the extension could not activate page capture",
  "chrome.screenshots.hintUnpaired":
    "Pair this browser to change this setting for your paired browsers.",
  "chrome.screenshots.hintUnsupported":
    "Your gateway needs an update before page screenshots can be turned on.",
  "chrome.screenshots.hintUnavailable":
    "Your gateway cannot store screenshots right now, so none are taken.",
  "chrome.screenshots.hintNeedPermission":
    "Screenshots are on for your paired browsers, but Chrome has not allowed this browser to take them.",
  "chrome.screenshots.hintDefault":
    "This setting is shared by every browser paired to this gateway. Chrome asks each browser for permission to take screenshots.",
  "chrome.screenshots.allowOk": "This browser now takes page screenshots.",
  "chrome.screenshots.allowDenied": "Chrome did not allow screenshots in this browser.",
  "chrome.screenshots.toggleDenied":
    "Chrome did not allow screenshots in this browser, so they were not turned on.",
  "chrome.screenshots.couldNotChange": "Could not change screenshots: {error}",
  "chrome.screenshots.enabledOk":
    "Every paired browser now saves a screenshot of each page it captures.",
  "chrome.screenshots.disabledOk":
    "Paired browsers no longer save page screenshots. Saved ones stay with their pages.",

  // Chrome notes & find HTML + panels
  "chrome.find.brandSub": "Personal index",
  "chrome.find.inputAria": "Find in Omnesis",
  "chrome.find.inputPlaceholder": "What are you looking for?",
  "chrome.find.searchAria": "Search",
  "chrome.find.agentSearchAria": "Search with agent mode",
  "chrome.find.opening": "Opening Find…",
  "chrome.find.openSettings": "Open settings",
  "chrome.find.agentAuto": "Agentic mode auto enabled",
  "chrome.find.agentRequested": "Agentic mode enabled",
  "chrome.find.resultsAria": "Search results",
  "chrome.find.footerHint": "↑ ↓ to choose · Enter to open · Ctrl / ⌘ + Enter for a new copy.",
  "chrome.find.couldNotOpenResult": "This result could not open",
  "chrome.find.unavailableGateway": "Find is unavailable on this gateway.",
  "chrome.find.unavailable":
    "Find is unavailable. Check the gateway connection and experimental mode.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Searching your Omnesis…",
  "chrome.find.interrupted": "Search was interrupted. Results are kept; search again to continue.",
  "chrome.find.emptyPrompt": "Find something you remember.",
  "chrome.find.notSavedPressEnter":
    "This search is no longer saved in the browser. Press Enter to search again.",
  "chrome.find.pressEnter": "Press Enter to search.",
  "chrome.find.noResults": "No browser links found. Try a different query.",
  "chrome.find.resultsSummary": {
    one: "{count} result · ↑ ↓ to choose · Enter to open",
    other: "{count} results · ↑ ↓ to choose · Enter to open",
  },
  "chrome.find.openTabBadge": "Open tab",
  "chrome.find.fromEvidence": "From {titles}",
  "chrome.find.gatewayUnavailable": "Gateway unavailable",
  "chrome.find.searchFailed": "Search failed",
  "chrome.find.searchFailedRetry": "Search failed. Try again.",

  "chrome.notes.opening": "Opening your note…",
  "chrome.notes.newNoteBtn": "New note",
  "chrome.notes.editSavedLabel": "Edit saved note",
  "chrome.notes.originalAttachedHint": "The original page and selected passage stay attached.",
  "chrome.notes.saveChanges": "Save changes",
  "chrome.notes.discardChanges": "Discard changes",
  "chrome.notes.editsKeptHint": "Ctrl / ⌘ + Enter to save. Edits are kept in this browser.",
  "chrome.notes.selectedPassage": "Selected passage",
  "chrome.notes.yourNote": "Your note",
  "chrome.notes.notePlaceholder": "What would you like to remember?",
  "chrome.notes.saveToOmnesis": "Save to Omnesis",
  "chrome.notes.discardDraft": "Discard draft",
  "chrome.notes.draftsKeptHint": "Ctrl / ⌘ + Enter to save. Drafts are kept in this browser.",
  "chrome.notes.unsupported": "Tell Omnesis is unavailable on this gateway. Your draft is kept.",
  "chrome.notes.disabled":
    "Tell Omnesis is unavailable. Check the gateway connection and experimental mode. Your draft is kept.",
  "chrome.notes.pendingSync": {
    one: "{count} note is waiting to sync. Kept safely in this browser.",
    other: "{count} notes are waiting to sync. Kept safely in this browser.",
  },
  "chrome.notes.saved": "Saved to Omnesis.",
  "chrome.notes.writePrompt": "Write a note about this page.",
  "chrome.notes.editUnsent": "Edit unsent note: {title}",
  "chrome.notes.reopenFailed": "Your unsent note could not be reopened.",
  "chrome.notes.extensionUnavailable":
    "The extension is unavailable. Reopen this panel to continue.",
  "chrome.notes.charsOver": "{count} characters over the limit. Shorten your note or quotation.",
  "chrome.notes.charsLeft": "{count} characters left, including page and quotation",
  "chrome.notes.draftNotSaved": "Draft could not be saved. Keep this panel open and try again.",
  "chrome.notes.draftDiscarded":
    "Draft discarded. Use the shortcut, page menu or popup to start a new note.",
  "chrome.notes.draftNotDiscarded": "Your draft was not discarded.",
  "chrome.notes.notSavedDraftKept": "Your note was not saved. Your draft is kept.",
  "chrome.notes.notSentDraftKept": "Your note was not sent. Your draft is kept.",
  "chrome.notes.savedOnPage": "Saved notes on this page",
  "chrome.notes.editKeptRetry": "Your edit is kept. Try again.",
  "chrome.notes.savedUnavailable": "Saved notes are unavailable. Your edit is kept.",
  "chrome.notes.editBrowserSaveFailed":
    "Your edit could not be saved in this browser. Keep this panel open and try again.",
  "chrome.notes.changesSaved": "Changes saved to Omnesis.",
  "chrome.notes.editNotSent": "Your edit was not sent. Try again.",
  "chrome.notes.newNoteConnectFailed":
    "A new note could not open. Check the gateway connection and try again.",
  "chrome.notes.newNoteFailed": "A new note could not open. Try again.",
  "chrome.notes.unpairCheckError": "Could not check unsent notes. Try unpairing again.",
  "chrome.notes.unpairConfirm":
    "Unpairing deletes this browser’s drafts, unsaved edits and unsent notes. Saved notes remain in Omnesis. Unpair?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "Finishing your sign-in…",
  "chrome.signIn.finishingDetail": "Omnesis is connecting your account.",
  "chrome.signIn.slow": "Go back to Omnesis",
  "chrome.signIn.slowDetail": "The sign-in was handed over. The Omnesis tab shows how it went.",
  "chrome.signIn.done": "Signed in",
  "chrome.signIn.closeTab": "You can close this tab.",
  "chrome.signIn.refused": "Sign-in declined",
  "chrome.signIn.failed": "The sign-in did not finish",
  "chrome.signIn.retryDetail": "Go back to the Omnesis tab to try again. You can close this tab.",
  "chrome.signIn.over": "This sign-in is over",
} as const satisfies Record<string, string | PluralForms>;

export type ExtensionI18nKey = keyof typeof en;
export type ExtensionCatalog = {
  [K in ExtensionI18nKey]: (typeof en)[K] extends string ? string : PluralForms;
};
