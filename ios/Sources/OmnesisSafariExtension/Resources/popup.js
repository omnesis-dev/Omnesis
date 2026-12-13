"use strict";
(() => {
  // src/chrome/message-timeout.ts
  function messageWithTimeout(work, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("extension message timed out")), timeoutMs);
      void work.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  // src/chrome/messages.ts
  var CAPTURE_STATUS_MESSAGE = { type: "capture-status" };

  // ../packages/providers/web/src/capture-policy.ts
  var MAX_CAPTURE_DOMAIN_CHARS = 253;
  function normalizeCaptureDomain(input) {
    const trimmed = input.trim().toLowerCase().replace(/^\.+/, "");
    if (!trimmed) return "";
    let host;
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`);
      host = url.hostname.toLowerCase().replace(/\.+$/, "");
    } catch {
      return "";
    }
    if (!host || host.length > MAX_CAPTURE_DOMAIN_CHARS) return "";
    if (/^\d+(?:\.\d+){3}$/.test(host)) {
      return host.split(".").every((octet) => Number(octet) <= 255) ? host : "";
    }
    const labels = host.split(".");
    return labels.length >= 2 && labels.every(
      (label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
    ) ? host : "";
  }

  // ../packages/config/src/locale.ts
  var SUPPORTED_LOCALES = ["en", "it"];
  var DEFAULT_LOCALE = "en";
  var LOCALE_SETTINGS = ["auto", ...SUPPORTED_LOCALES];

  // ../packages/core/src/i18n.ts
  function isSupportedLocale(value) {
    return typeof value === "string" && SUPPORTED_LOCALES.includes(value);
  }
  function negotiateLocale(preferred) {
    for (const tag of preferred) {
      if (typeof tag !== "string") continue;
      const primary = tag.trim().split(/[-_.@]/, 1)[0]?.toLowerCase();
      if (primary && isSupportedLocale(primary)) return primary;
    }
    return DEFAULT_LOCALE;
  }
  var pluralRules = /* @__PURE__ */ new Map();
  function pluralForm(locale, count, forms) {
    let rules = pluralRules.get(locale);
    if (!rules) {
      rules = new Intl.PluralRules(locale);
      pluralRules.set(locale, rules);
    }
    return forms[rules.select(count)] ?? forms.other;
  }
  function interpolate(template, params = {}) {
    return template.replace(
      /\{(\w+)\}/g,
      (whole, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole
    );
  }

  // src/i18n/en.ts
  var en = {
    // Safari popup
    "safari.brandSub": "Safari capture",
    "safari.thisSite": "This site",
    "safari.allSites": "All sites",
    "safari.pauseHour": "Pause for an hour",
    "safari.pauseOpen": "Pause until I resume",
    "safari.resume": "Resume capture",
    "safari.checking": "Checking…",
    "safari.unpairedHeadline": "Not connected yet",
    "safari.unpairedDetail": "Open the Omnesis app and pair it with your gateway. Pages you read in Safari are then saved to your index.",
    "safari.queuedWaiting": {
      one: "{count} page is waiting to be sent.",
      other: "{count} pages are waiting to be sent."
    },
    "safari.lastSavedAt": "Last page saved at {time}.",
    "safari.waitingPolicyHeadline": "Waiting for your gateway",
    "safari.waitingPolicyDetail": "Nothing is captured until {gatewayHost} has sent its capture settings.",
    "safari.pausedHeadline": "Capture is paused",
    "safari.pausedUntil": "Resumes at {time}.",
    "safari.pausedIndefinite": "Paused until you resume it.",
    "safari.refusedHeadline": "Open the Omnesis app",
    "safari.refusedDetail": "Your gateway refused Safari's connection. Opening the app reconnects it; pages already read are kept on this device.",
    "safari.unreachableHeadline": "Can't reach your gateway",
    "safari.unreachableDetail": "Pages are kept on this device and sent when {gatewayHost} answers again.",
    "safari.siteExcludedHeadline": "This site is not captured",
    "safari.connectedTo": "Connected to {gatewayHost}.",
    "safari.blockedHeadline": "Not allowed on this site yet",
    "safari.blockedDetail": "Allow Omnesis for this website in Safari's page menu, then reload the page. Until then nothing here is read.",
    "safari.pageExcludedHeadline": "This page is not captured",
    "safari.sensitiveFieldDetail": "Pages with a password, code or card field are never read.",
    "safari.capturingHeadline": "Saving pages you read",
    "safari.includeSite": "Capture this site again",
    "safari.excludeSite": "Don't capture this site",
    "safari.appNoAnswer": "The Omnesis app did not answer.",
    // Chrome shared / HTML
    "chrome.brandSub": "Browser capture",
    "chrome.tellOmnesis": "Tell Omnesis",
    "chrome.tellOmnesisShortcutMissing": "Tell Omnesis · Assign a shortcut in chrome://extensions/shortcuts",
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
    "chrome.badge.badScope": "Omnesis — pairing scope is outdated or unexpected; re-pair to use write:web only",
    "chrome.badge.missingHost": "Omnesis — HTTPS page access is missing; open Pairing settings to grant it",
    "chrome.badge.handoffDelayed": "Omnesis — capture handoff delayed; retrying while the page remains open",
    "chrome.badge.serverPaused": "Omnesis — collecting from this browser is paused in Omnesis",
    "chrome.badge.serverRemoved": "Omnesis — the Browser source was removed in Omnesis; re-pair to resume",
    "chrome.badge.retry": "Omnesis — upload retained for retry: {reason}",
    "chrome.badge.paused": "Omnesis — capture paused",
    "chrome.badge.unreachable": "Omnesis — gateway unreachable{queued}",
    "chrome.badge.unreachableQueued": "; {count} queued",
    "chrome.badge.degraded": "Omnesis — gateway check was inconclusive{reason}",
    "chrome.badge.waitingPolicy": "Omnesis — waiting for the gateway's capture settings; nothing is captured yet",
    "chrome.badge.queueCorruption": "Omnesis — damaged pending uploads were discarded; new captures continue",
    "chrome.badge.queueOverflow": "Omnesis — local upload budget was reached; older pending data was discarded",
    "chrome.badge.failure": "Omnesis — an upload was discarded: {reason}",
    "chrome.badge.queued": {
      one: "Omnesis — {count} upload queued",
      other: "Omnesis — {count} uploads queued"
    },
    "chrome.badge.ready": "Omnesis — ready to capture",
    "chrome.warn.gatewayVersion": "This gateway ({gatewayVersion}) is behind this extension's capture requirements ({floor}). Update the gateway.",
    "chrome.warn.rejected": "Pages are being rejected by the gateway: {reason}. Re-pair this browser to refresh its token.",
    "chrome.warn.missingWriteScope": "token lacks the required write scope",
    "chrome.warn.badScope": "This browser's pairing has an outdated or unexpected scope instead of write:web only. Re-pair to fix.",
    "chrome.warn.missingHost": "Chrome is not allowing Omnesis to watch HTTPS pages. Open Pairing settings and grant HTTPS page access.",
    "chrome.warn.handoffDelayed": "Capture handoff is delayed. Omnesis is retrying; keep the page open.",
    "chrome.warn.serverPaused": "Collecting from this browser is paused in Omnesis. Resume the Browser source there to continue.",
    "chrome.warn.serverRemoved": "Omnesis stopped collecting from this browser — the Browser source was removed. Re-pair this browser to resume.",
    "chrome.warn.retryDoc": "Page upload failed: {reason}. The upload is retained and will retry automatically.",
    "chrome.warn.retryVisit": "Visit-analytics upload failed: {reason}. The upload is retained and will retry automatically.",
    "chrome.warn.unreachable": "Can't reach the gateway right now — captures are queued and will sync when it's back.",
    "chrome.warn.degraded": "The gateway answered, but its health check was inconclusive{reason}. Omnesis will check again automatically.",
    "chrome.warn.waitingPolicy": "Capture settings have not been loaded from the gateway yet. Nothing is captured until they are; Omnesis keeps trying.",
    "chrome.warn.queueCorruptionUnknown": "Stored pending uploads were damaged and had to be reset. New pages will continue syncing.",
    "chrome.warn.queueCorruptionCount": {
      one: "{count} damaged pending upload was discarded. New pages will continue syncing.",
      other: "{count} damaged pending uploads were discarded. New pages will continue syncing."
    },
    "chrome.warn.queueOverflow": "The local upload budget was reached. {docs} and {visits} discarded; new captures continue.",
    "chrome.warn.queueOverflowDocs": {
      one: "{count} page upload was",
      other: "{count} page uploads were"
    },
    "chrome.warn.queueOverflowVisits": {
      one: "{count} visit-analytics upload was",
      other: "{count} visit-analytics uploads were"
    },
    "chrome.warn.failureDoc": {
      one: "{count} page upload was discarded: {reason}.",
      other: "{count} page uploads were discarded: {reason}."
    },
    "chrome.warn.failureVisit": {
      one: "{count} visit-analytics upload was discarded: {reason}.",
      other: "{count} visit-analytics uploads were discarded: {reason}."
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
    "chrome.page.notAttachedWarn": "Omnesis is not watching this already-open page. Reload the page to attach capture.",
    // Chrome popup
    "chrome.popup.connectIntro": "Save the pages you read to your private index. Connect with a pairing code or your Omnesis account.",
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
    "chrome.popup.excludeHint": "Excluded domains and pauses are shared by every browser paired to this gateway.",
    "chrome.popup.screenshotsLabel": "Save a screenshot of each page",
    "chrome.popup.screenshotsHint": "The visible part of the page, shared by every paired browser. Screenshots are not redacted like text; each is deleted with its page.",
    "chrome.popup.screenshotsNotAllowed": "Chrome has not allowed this browser to take screenshots yet.",
    "chrome.popup.allowScreenshots": "Allow screenshots",
    "chrome.popup.recentSummary": "Recently synced pages",
    "chrome.popup.justNow": "just now",
    "chrome.popup.minutesAgo": "{count}m ago",
    "chrome.popup.hoursAgo": "{count}h ago",
    "chrome.popup.daysAgo": "{count}d ago",
    "chrome.popup.resumesInMin": "resumes in {min}m",
    "chrome.popup.resumesInHr": "resumes in {hr}h{minPart}",
    "chrome.popup.controlFailedWarn": "The capture control did not reach the extension background worker. Reload the extension and try again.",
    "chrome.popup.stateControlFailed": "Control failed",
    "chrome.popup.checkFailedWarn": "The extension background check failed. Reload this extension from chrome://extensions.",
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
    "chrome.options.descConnect": "Create a Browser extension pairing code in Settings → Devices on your gateway.",
    "chrome.options.tailscaleTitle": "Using Tailscale?",
    "chrome.options.tailscaleP1": "This looks like a Tailscale address. For a private gateway, install or open Tailscale on this computer and connect to the same Tailscale network as your gateway. Then try again with the same pairing code.",
    "chrome.options.tailscaleInstall": "Install Tailscale",
    "chrome.options.tailscaleP2": "If it still fails, check that the gateway is online and that Chrome trusts its HTTPS certificate.",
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
    "chrome.options.gatewayUrlHint": "Use a browser-trusted HTTPS hostname. IP addresses and untrusted certificates are not supported.",
    "chrome.options.pairingCodeLabel": "Pairing code",
    "chrome.options.pairingCodePlaceholder": "10-character code",
    "chrome.options.continue": "Continue",
    "chrome.options.connectAccountAria": "Connect with an Omnesis account",
    "chrome.options.haveAccount": "Have an Omnesis account?",
    "chrome.options.accountHint": "Accounts are invite-only. Sign in with Google or a passkey.",
    "chrome.options.signIn": "Sign in to Omnesis",
    "chrome.options.chooseGateway": "Choose your gateway",
    "chrome.options.verifyDevicePrompt": "Open Omnesis on a device you already use and approve this browser only if its code matches:",
    "chrome.options.waitingApproval": "Waiting for your approval…",
    "chrome.options.codesMatch": "Codes match — continue",
    "chrome.options.cancelSignIn": "Cancel sign-in",
    "chrome.options.keepTabOpen": "Keep this tab open until setup is complete.",
    "chrome.options.profileNameTitle": "This Chrome profile’s name",
    "chrome.options.profileLabelInput": "Profile name",
    "chrome.options.profilePlaceholder": "Work Chrome",
    "chrome.options.profileHint": "Shown beside pages captured from this Chrome profile. Example: Work Chrome, Personal Chrome.",
    "chrome.options.profileMissing": "Add a name so Omnesis knows which Chrome profile captured each page.",
    "chrome.options.saveProfileName": "Save profile name",
    "chrome.options.disclosureTitle": "Browser capture",
    "chrome.options.disclosureP1": "Omnesis captures the readable content, URL and title of HTTPS pages you read, along with visit times, focused dwell time and this Chrome profile’s name. This can include pages you’re signed in to. Captures go only to the gateway you choose.",
    "chrome.options.disclosureP2": "Page screenshots are off unless enabled in Settings. When enabled, they save the visible part of each captured page without redaction.",
    "chrome.options.disclosureP3Prefix": "Incognito windows, sign-in pages and excluded sites are never captured. You can pause capture, exclude sites or unpair at any time.",
    "chrome.options.privacyPolicy": "Privacy policy",
    "chrome.options.storageSummary": "Storage and privacy",
    "chrome.options.storageBody": "Capture starts after a page stays focused for at least five seconds. Captures wait in a bounded local retry queue. The gateway credential, stable browser device ID, queue and recent delivery status are stored locally in this Chrome profile. Capture settings, including page screenshots, are stored on your gateway and shared by its paired browsers.",
    "chrome.options.captureConsent": "I understand and want to start browser capture.",
    "chrome.options.startCapturing": "Start capturing",
    "chrome.options.back": "Back",
    "chrome.options.unpairedAccessWarn": "Chrome page access is still granted, but capture is inactive while unpaired.",
    "chrome.options.removeHttpsAccess": "Remove HTTPS page access",
    "chrome.options.excludedSitesTitle": "Excluded sites",
    "chrome.options.excludedSitesDesc": "These sites are never captured. Subdomains are included, and exclusions apply to every browser connected to this gateway.",
    "chrome.options.addDomainLabel": "Add a domain",
    "chrome.options.exclusionPurge": "Also delete the pages already captured from this domain",
    "chrome.options.excludeDomainBtn": "Exclude domain",
    "chrome.options.exclusionsEmpty": "No domains excluded yet.",
    "chrome.options.exclusionsUnpaired": "Pair this browser to manage the exclusions shared by your paired browsers.",
    "chrome.options.exclusionsLoading": "Capture settings have not been loaded from the gateway yet.",
    "chrome.options.screenshotsTitle": "Page screenshots",
    "chrome.options.screenshotsDesc": "When this is on, every browser paired to your gateway also saves a screenshot of the visible part of each page it captures, and Omnesis shows it as the page's preview. Screenshots are not redacted the way captured text is: whatever the page shows on screen is in the image. A screenshot is deleted with its page. Off unless you turn it on. Chrome only lets an extension take screenshots with access to all sites, so turning this on asks Chrome for that in this browser; each other paired browser asks once, here.",
    "chrome.options.allowScreenshotsBrowser": "Allow screenshots in this browser",
    "chrome.options.setupGateway": "Gateway: {url}",
    "chrome.options.accountConsentError": "Read the capture disclosure and confirm you want to start browser capture.",
    "chrome.options.signInFailed": "Sign-in failed: {error}",
    "chrome.options.connectingGateway": "Connecting to {name}…",
    "chrome.options.approveBrowserInfo": "Approve this browser on a device you already use.",
    "chrome.options.approvedConfirmCode": "Approved. Confirm that this is the code you compared on your other device.",
    "chrome.options.confirmCodesMatched": "Confirm the codes matched to finish connecting.",
    "chrome.options.signInWindowInfo": "Sign in with Google or a passkey in the Omnesis window.",
    "chrome.options.noGatewaysError": "This account has no gateways. Connect your gateway to this Omnesis account, then try again.",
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
    "chrome.pairing.wrongKind": "This code is for another kind of device. In Omnesis, open Sources, add Web Pages to get a code for this browser, then enter that code here.",
    "chrome.options.couldNotStartCapture": "Could not start capture: {error}",
    "chrome.options.setupCancelled": "Connection setup cancelled. Choose how to connect again.",
    "chrome.options.couldNotLoadConnection": "Could not load connection settings: {error}",
    "chrome.options.profileSaved": "Chrome profile name saved.",
    "chrome.options.couldNotSaveProfile": "Could not save profile name: {error}",
    "chrome.options.unpairPermWarn": "Unpaired, but Chrome could not remove page access: {warning}. Remove it in the extension's site-access settings.",
    "chrome.options.unpairedOk": "Unpaired. The extension will stop pushing until you pair again.",
    "chrome.options.unpairFailed": "Unpair failed: {error}",
    "chrome.options.revokePermWarn": "Chrome could not remove page access: {warning}. Remove it in the extension's site-access settings.",
    "chrome.options.httpsRemoved": "HTTPS page access removed.",
    "chrome.options.couldNotRemoveAccess": "Could not remove page access: {error}",
    "chrome.options.httpsGranted": "HTTPS page access granted. Reload any already-open page to start watching it.",
    "chrome.options.couldNotGrantAccess": "Could not grant page access: {error}",
    "chrome.options.removeBtn": "Remove",
    "chrome.options.couldNotUpdateExclusions": "Could not update exclusions: {error}",
    "chrome.options.domainNoLongerExcluded": "{domain} is no longer excluded in any paired browser.",
    "chrome.options.invalidDomain": `"{value}" isn't a valid domain.`,
    "chrome.options.domainExcludedPurged": {
      one: "{domain} is excluded in every paired browser; {count} captured page deleted.",
      other: "{domain} is excluded in every paired browser; {count} captured pages deleted."
    },
    "chrome.options.domainExcluded": "{domain} is excluded in every paired browser.",
    "chrome.options.signInCancelled": "Sign-in cancelled. Close the sign-in window if it is still open.",
    "chrome.options.couldNotLoadSettings": "Could not load extension settings: {error}. Reload the extension and this page, then try again.",
    // Chrome options actions & screenshots
    "chrome.actions.couldNotSavePairing": "the extension could not save the pairing",
    "chrome.actions.couldNotSaveProfile": "the extension could not save the profile name",
    "chrome.actions.couldNotActivateCapture": "the extension could not activate page capture",
    "chrome.screenshots.hintUnpaired": "Pair this browser to change this setting for your paired browsers.",
    "chrome.screenshots.hintUnsupported": "Your gateway needs an update before page screenshots can be turned on.",
    "chrome.screenshots.hintUnavailable": "Your gateway cannot store screenshots right now, so none are taken.",
    "chrome.screenshots.hintNeedPermission": "Screenshots are on for your paired browsers, but Chrome has not allowed this browser to take them.",
    "chrome.screenshots.hintDefault": "This setting is shared by every browser paired to this gateway. Chrome asks each browser for permission to take screenshots.",
    "chrome.screenshots.allowOk": "This browser now takes page screenshots.",
    "chrome.screenshots.allowDenied": "Chrome did not allow screenshots in this browser.",
    "chrome.screenshots.toggleDenied": "Chrome did not allow screenshots in this browser, so they were not turned on.",
    "chrome.screenshots.couldNotChange": "Could not change screenshots: {error}",
    "chrome.screenshots.enabledOk": "Every paired browser now saves a screenshot of each page it captures.",
    "chrome.screenshots.disabledOk": "Paired browsers no longer save page screenshots. Saved ones stay with their pages.",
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
    "chrome.find.unavailable": "Find is unavailable. Check the gateway connection and experimental mode.",
    "chrome.find.activityPrefix": "Omnesis · {activity}",
    "chrome.find.searching": "Searching your Omnesis…",
    "chrome.find.interrupted": "Search was interrupted. Results are kept; search again to continue.",
    "chrome.find.emptyPrompt": "Find something you remember.",
    "chrome.find.notSavedPressEnter": "This search is no longer saved in the browser. Press Enter to search again.",
    "chrome.find.pressEnter": "Press Enter to search.",
    "chrome.find.noResults": "No browser links found. Try a different query.",
    "chrome.find.resultsSummary": {
      one: "{count} result · ↑ ↓ to choose · Enter to open",
      other: "{count} results · ↑ ↓ to choose · Enter to open"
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
    "chrome.notes.disabled": "Tell Omnesis is unavailable. Check the gateway connection and experimental mode. Your draft is kept.",
    "chrome.notes.pendingSync": {
      one: "{count} note is waiting to sync. Kept safely in this browser.",
      other: "{count} notes are waiting to sync. Kept safely in this browser."
    },
    "chrome.notes.saved": "Saved to Omnesis.",
    "chrome.notes.writePrompt": "Write a note about this page.",
    "chrome.notes.editUnsent": "Edit unsent note: {title}",
    "chrome.notes.reopenFailed": "Your unsent note could not be reopened.",
    "chrome.notes.extensionUnavailable": "The extension is unavailable. Reopen this panel to continue.",
    "chrome.notes.charsOver": "{count} characters over the limit. Shorten your note or quotation.",
    "chrome.notes.charsLeft": "{count} characters left, including page and quotation",
    "chrome.notes.draftNotSaved": "Draft could not be saved. Keep this panel open and try again.",
    "chrome.notes.draftDiscarded": "Draft discarded. Use the shortcut, page menu or popup to start a new note.",
    "chrome.notes.draftNotDiscarded": "Your draft was not discarded.",
    "chrome.notes.notSavedDraftKept": "Your note was not saved. Your draft is kept.",
    "chrome.notes.notSentDraftKept": "Your note was not sent. Your draft is kept.",
    "chrome.notes.savedOnPage": "Saved notes on this page",
    "chrome.notes.editKeptRetry": "Your edit is kept. Try again.",
    "chrome.notes.savedUnavailable": "Saved notes are unavailable. Your edit is kept.",
    "chrome.notes.editBrowserSaveFailed": "Your edit could not be saved in this browser. Keep this panel open and try again.",
    "chrome.notes.changesSaved": "Changes saved to Omnesis.",
    "chrome.notes.editNotSent": "Your edit was not sent. Try again.",
    "chrome.notes.newNoteConnectFailed": "A new note could not open. Check the gateway connection and try again.",
    "chrome.notes.newNoteFailed": "A new note could not open. Try again.",
    "chrome.notes.unpairCheckError": "Could not check unsent notes. Try unpairing again.",
    "chrome.notes.unpairConfirm": "Unpairing deletes this browser’s drafts, unsaved edits and unsent notes. Saved notes remain in Omnesis. Unpair?"
  };

  // src/i18n/it.ts
  var it = {
    // Safari popup
    "safari.brandSub": "Acquisizione Safari",
    "safari.thisSite": "Questo sito",
    "safari.allSites": "Tutti i siti",
    "safari.pauseHour": "Metti in pausa per un'ora",
    "safari.pauseOpen": "Metti in pausa finché non riprendo",
    "safari.resume": "Riprendi acquisizione",
    "safari.checking": "Verifica…",
    "safari.unpairedHeadline": "Non ancora connesso",
    "safari.unpairedDetail": "Apri l'app Omnesis e abbinala al tuo gateway. Le pagine che leggi in Safari verranno salvate nel tuo indice.",
    "safari.queuedWaiting": {
      one: "{count} pagina in attesa di invio.",
      other: "{count} pagine in attesa di invio."
    },
    "safari.lastSavedAt": "Ultima pagina salvata alle {time}.",
    "safari.waitingPolicyHeadline": "In attesa del gateway",
    "safari.waitingPolicyDetail": "Nulla viene acquisito finché {gatewayHost} non invia le impostazioni di acquisizione.",
    "safari.pausedHeadline": "Acquisizione in pausa",
    "safari.pausedUntil": "Riprende alle {time}.",
    "safari.pausedIndefinite": "In pausa finché non la riprendi.",
    "safari.refusedHeadline": "Apri l'app Omnesis",
    "safari.refusedDetail": "Il gateway ha rifiutato la connessione di Safari. Aprendo l'app si riconnette; le pagine già lette restano su questo dispositivo.",
    "safari.unreachableHeadline": "Impossibile raggiungere il gateway",
    "safari.unreachableDetail": "Le pagine restano su questo dispositivo e verranno inviate quando {gatewayHost} risponderà di nuovo.",
    "safari.siteExcludedHeadline": "Questo sito non viene acquisito",
    "safari.connectedTo": "Connesso a {gatewayHost}.",
    "safari.blockedHeadline": "Non ancora consentito su questo sito",
    "safari.blockedDetail": "Consenti Omnesis per questo sito nel menu pagina di Safari, poi ricarica la pagina. Finché non lo fai, nulla viene letto qui.",
    "safari.pageExcludedHeadline": "Questa pagina non viene acquisita",
    "safari.sensitiveFieldDetail": "Le pagine con campi password, codici o carte non vengono mai lette.",
    "safari.capturingHeadline": "Salvataggio delle pagine lette",
    "safari.includeSite": "Acquisisci di nuovo questo sito",
    "safari.excludeSite": "Non acquisire questo sito",
    "safari.appNoAnswer": "L'app Omnesis non ha risposto.",
    // Chrome shared / HTML
    "chrome.brandSub": "Acquisizione browser",
    "chrome.tellOmnesis": "Racconta a Omnesis",
    "chrome.tellOmnesisShortcutMissing": "Racconta a Omnesis · Assegna una scorciatoia in chrome://extensions/shortcuts",
    "chrome.tellOmnesisShortcut": "Racconta a Omnesis · {shortcut}",
    "chrome.yes": "Sì",
    "chrome.no": "No",
    "chrome.checking": "verifica…",
    "chrome.sourceFallback": "Sorgente",
    "chrome.pageFallback": "Pagina",
    "chrome.noteFallback": "Nota",
    "chrome.tryAgain": "Riprova",
    "chrome.workerUnavailable": "worker in background non disponibile",
    "chrome.workerShortUnavailable": "worker non disponibile",
    // Chrome badge & status presentation
    "chrome.badge.notPaired": "Omnesis — non abbinato",
    "chrome.badge.rejected": "Omnesis — pagine rifiutate dal gateway{reason}. Riabbina per risolvere.",
    "chrome.badge.badScope": "Omnesis — l'ambito di abbinamento è obsoleto o imprevisto; riabbina per usare solo write:web",
    "chrome.badge.missingHost": "Omnesis — manca l'accesso alle pagine HTTPS; apri le impostazioni di abbinamento per concederlo",
    "chrome.badge.handoffDelayed": "Omnesis — trasferimento dell'acquisizione in ritardo; nuovo tentativo finché la pagina resta aperta",
    "chrome.badge.serverPaused": "Omnesis — la raccolta da questo browser è in pausa in Omnesis",
    "chrome.badge.serverRemoved": "Omnesis — la sorgente Browser è stata rimossa in Omnesis; riabbina per riprendere",
    "chrome.badge.retry": "Omnesis — caricamento conservato per nuovo tentativo: {reason}",
    "chrome.badge.paused": "Omnesis — acquisizione in pausa",
    "chrome.badge.unreachable": "Omnesis — gateway non raggiungibile{queued}",
    "chrome.badge.unreachableQueued": "; {count} in coda",
    "chrome.badge.degraded": "Omnesis — verifica del gateway non conclusiva{reason}",
    "chrome.badge.waitingPolicy": "Omnesis — in attesa delle impostazioni di acquisizione dal gateway; nulla viene acquisito",
    "chrome.badge.queueCorruption": "Omnesis — caricamenti danneggiati in sospeso scartati; le nuove acquisizioni continuano",
    "chrome.badge.queueOverflow": "Omnesis — raggiunto il limite locale di caricamento; i dati più vecchi in sospeso sono stati scartati",
    "chrome.badge.failure": "Omnesis — un caricamento è stato scartato: {reason}",
    "chrome.badge.queued": {
      one: "Omnesis — {count} caricamento in coda",
      other: "Omnesis — {count} caricamenti in coda"
    },
    "chrome.badge.ready": "Omnesis — pronto ad acquisire",
    "chrome.warn.gatewayVersion": "Questo gateway ({gatewayVersion}) è precedente ai requisiti di acquisizione di questa estensione ({floor}). Aggiorna il gateway.",
    "chrome.warn.rejected": "Le pagine vengono rifiutate dal gateway: {reason}. Riabbina questo browser per aggiornare il token.",
    "chrome.warn.missingWriteScope": "il token non ha l'ambito di scrittura richiesto",
    "chrome.warn.badScope": "L'abbinamento di questo browser ha un ambito obsoleto o imprevisto invece di solo write:web. Riabbina per risolvere.",
    "chrome.warn.missingHost": "Chrome non consente a Omnesis di osservare le pagine HTTPS. Apri le impostazioni di abbinamento e concedi l'accesso alle pagine HTTPS.",
    "chrome.warn.handoffDelayed": "Il trasferimento dell'acquisizione è in ritardo. Omnesis sta riprovando; tieni aperta la pagina.",
    "chrome.warn.serverPaused": "La raccolta da questo browser è in pausa in Omnesis. Riprendi lì la sorgente Browser per continuare.",
    "chrome.warn.serverRemoved": "Omnesis ha interrotto la raccolta da questo browser — la sorgente Browser è stata rimossa. Riabbina questo browser per riprendere.",
    "chrome.warn.retryDoc": "Caricamento pagina non riuscito: {reason}. Il caricamento è conservato e verrà ritentato automaticamente.",
    "chrome.warn.retryVisit": "Caricamento statistiche di visita non riuscito: {reason}. Il caricamento è conservato e verrà ritentato automaticamente.",
    "chrome.warn.unreachable": "Impossibile raggiungere il gateway in questo momento — le acquisizioni sono in coda e verranno sincronizzate al ritorno.",
    "chrome.warn.degraded": "Il gateway ha risposto, ma il controllo di integrità non è stato conclusivo{reason}. Omnesis ricontrollerà automaticamente.",
    "chrome.warn.waitingPolicy": "Le impostazioni di acquisizione non sono ancora state caricate dal gateway. Nulla viene acquisito finché non arrivano; Omnesis continua a provare.",
    "chrome.warn.queueCorruptionUnknown": "I caricamenti salvati in sospeso erano danneggiati e sono stati azzerati. Le nuove pagine continueranno a sincronizzarsi.",
    "chrome.warn.queueCorruptionCount": {
      one: "{count} caricamento danneggiato in sospeso è stato scartato. Le nuove pagine continueranno a sincronizzarsi.",
      other: "{count} caricamenti danneggiati in sospeso sono stati scartati. Le nuove pagine continueranno a sincronizzarsi."
    },
    "chrome.warn.queueOverflow": "Raggiunto il limite locale di caricamento. Scartati {docs} e {visits}; le nuove acquisizioni continuano.",
    "chrome.warn.queueOverflowDocs": {
      one: "{count} caricamento pagina",
      other: "{count} caricamenti pagina"
    },
    "chrome.warn.queueOverflowVisits": {
      one: "{count} caricamento statistiche di visita",
      other: "{count} caricamenti statistiche di visita"
    },
    "chrome.warn.failureDoc": {
      one: "{count} caricamento pagina è stato scartato: {reason}.",
      other: "{count} caricamenti pagina sono stati scartati: {reason}."
    },
    "chrome.warn.failureVisit": {
      one: "{count} caricamento statistiche di visita è stato scartato: {reason}.",
      other: "{count} caricamenti statistiche di visita sono stati scartati: {reason}."
    },
    // Chrome current page
    "chrome.page.excl.excluded-domain": "Escluso — questo sito è nella tua lista",
    "chrome.page.excl.owned-domain": "Coperto da un'altra sorgente",
    "chrome.page.excl.built-in-domain": "Sito di posta, messaggistica o password",
    "chrome.page.excl.skipped-path": "Pagina di accesso, pagamento o credenziali",
    "chrome.page.excl.sensitive-field": "Campo password, codice o carta in questa pagina",
    "chrome.page.excl.gateway-host": "Questo è il tuo gateway Omnesis",
    "chrome.page.excl.removed-page": "Eliminata dal tuo indice",
    "chrome.page.excl.invalid-url": "Non idonea",
    "chrome.page.excl.paused": "Acquisizione in pausa",
    "chrome.page.excl.no-policy": "In attesa delle impostazioni di acquisizione",
    "chrome.page.excl.unpaired": "Non abbinato",
    "chrome.page.excl.fallback": "Esclusa dalle impostazioni di acquisizione",
    "chrome.page.accessMissing": "Accesso non concesso",
    "chrome.page.checkFailed": "Verifica non riuscita",
    "chrome.page.unavailable": "Non disponibile",
    "chrome.page.ineligible": "Non idonea",
    "chrome.page.watching": "Collegata (permanenza 5s)",
    "chrome.page.checking": "Verifica idoneità",
    "chrome.page.handoffDelayed": "Trasferimento in ritardo — nuovo tentativo",
    "chrome.page.notAttached": "Non osservata — ricarica la pagina",
    "chrome.page.notAttachedWarn": "Omnesis non sta osservando questa pagina già aperta. Ricarica la pagina per collegare l'acquisizione.",
    // Chrome popup
    "chrome.popup.connectIntro": "Salva le pagine che leggi nel tuo indice privato. Connettiti con un codice di abbinamento o con il tuo account Omnesis.",
    "chrome.popup.ackWarning": "Chiudi avviso perdite passate",
    "chrome.popup.connectBrowser": "Connetti browser",
    "chrome.popup.settings": "Impostazioni",
    "chrome.popup.reviewConnection": "Rivedi connessione",
    "chrome.popup.labelGateway": "Gateway",
    "chrome.popup.labelPending": "Caricamenti in sospeso",
    "chrome.popup.labelCurrentPage": "Pagina corrente",
    "chrome.popup.labelLastSync": "Ultima pagina sincronizzata",
    "chrome.popup.connectionDetails": "Dettagli connessione",
    "chrome.popup.labelChecked": "Gateway controllato",
    "chrome.popup.labelPaired": "Abbinato",
    "chrome.popup.labelScope": "Può indicizzare pagine",
    "chrome.popup.excludeHint": "I domini esclusi e le pause sono condivisi tra tutti i browser abbinati a questo gateway.",
    "chrome.popup.screenshotsLabel": "Salva uno screenshot di ogni pagina",
    "chrome.popup.screenshotsHint": "La parte visibile della pagina, condivisa tra tutti i browser abbinati. Gli screenshot non vengono oscurati come il testo; ciascuno viene eliminato con la sua pagina.",
    "chrome.popup.screenshotsNotAllowed": "Chrome non ha ancora consentito a questo browser di acquisire screenshot.",
    "chrome.popup.allowScreenshots": "Consenti screenshot",
    "chrome.popup.recentSummary": "Pagine sincronizzate di recente",
    "chrome.popup.justNow": "proprio ora",
    "chrome.popup.minutesAgo": "{count}m fa",
    "chrome.popup.hoursAgo": "{count}h fa",
    "chrome.popup.daysAgo": "{count}g fa",
    "chrome.popup.resumesInMin": "riprende tra {min}m",
    "chrome.popup.resumesInHr": "riprende tra {hr}h{minPart}",
    "chrome.popup.controlFailedWarn": "Il comando di acquisizione non ha raggiunto il worker dell'estensione. Ricarica l'estensione e riprova.",
    "chrome.popup.stateControlFailed": "Comando non riuscito",
    "chrome.popup.checkFailedWarn": "Il controllo in background dell'estensione non è riuscito. Ricarica questa estensione da chrome://extensions.",
    "chrome.popup.stateCheckFailed": "Verifica non riuscita",
    "chrome.popup.pausedAll": "Acquisizione in pausa in tutti i browser abbinati",
    "chrome.popup.pausedAllUntil": "Acquisizione in pausa in tutti i browser abbinati — {resumesIn}",
    "chrome.popup.resumeCapturing": "Riprendi acquisizione",
    "chrome.popup.pauseAllLabel": "Metti in pausa l'acquisizione in tutti i browser abbinati",
    "chrome.popup.pause1h": "1 ora",
    "chrome.popup.pause1d": "1 giorno",
    "chrome.popup.pauseIndef": "Finché non riprendo",
    "chrome.popup.stateNotCapturing": "Non in acquisizione",
    "chrome.popup.hostExcluded": "{host} è escluso.",
    "chrome.popup.excludeHost": "Escludi {host}",
    "chrome.popup.excludeFailed": "Impossibile escludere {host}: {error}",
    "chrome.popup.stateUnpaired": "Non abbinato",
    "chrome.popup.statePaused": "In pausa",
    "chrome.popup.stateNotSyncing": "Non sincronizzato",
    "chrome.popup.stateSyncing": "Sincronizzazione",
    "chrome.popup.stateReady": "Pronto",
    // Chrome options
    "chrome.options.docTitle": "Omnesis — Impostazioni browser",
    "chrome.options.titlePaired": "Impostazioni browser",
    "chrome.options.titleSetup": "Configura acquisizione browser",
    "chrome.options.titleConnect": "Connetti a Omnesis",
    "chrome.options.descPaired": "Gestisci la connessione e le impostazioni di acquisizione di questo browser.",
    "chrome.options.descSetup": "Scegli un nome profilo e conferma cosa può acquisire questo browser.",
    "chrome.options.descConnect": "Crea un codice di abbinamento Estensione browser in Impostazioni → Dispositivi sul tuo gateway.",
    "chrome.options.tailscaleTitle": "Usi Tailscale?",
    "chrome.options.tailscaleP1": "Questo sembra un indirizzo Tailscale. Per un gateway privato, installa o apri Tailscale su questo computer e connettiti alla stessa rete Tailscale del tuo gateway. Poi riprova con lo stesso codice di abbinamento.",
    "chrome.options.tailscaleInstall": "Installa Tailscale",
    "chrome.options.tailscaleP2": "Se fallisce ancora, verifica che il gateway sia online e che Chrome si fidi del suo certificato HTTPS.",
    "chrome.options.connectedToPrefix": "Connesso a ",
    "chrome.options.captureOnly": "Solo acquisizione browser",
    "chrome.options.captureScopePrefix": "Ambito di acquisizione: ",
    "chrome.options.chromeNotWatching": "Chrome non consente a Omnesis di osservare le pagine HTTPS.",
    "chrome.options.grantHttps": "Concedi accesso alle pagine HTTPS",
    "chrome.options.unpair": "Disabbina",
    "chrome.options.connectManualAria": "Connetti con un codice di abbinamento",
    "chrome.options.wherePairingCode": "Dove ottenere un codice di abbinamento",
    "chrome.options.wherePairingCodePrefix": "Creane uno nel portale del gateway oppure esegui ",
    "chrome.options.gatewayUrlLabel": "URL del gateway",
    "chrome.options.gatewayUrlHint": "Usa un hostname HTTPS attendibile per il browser. Indirizzi IP e certificati non attendibili non sono supportati.",
    "chrome.options.pairingCodeLabel": "Codice di abbinamento",
    "chrome.options.pairingCodePlaceholder": "Codice a 10 caratteri",
    "chrome.options.continue": "Continua",
    "chrome.options.connectAccountAria": "Connetti con un account Omnesis",
    "chrome.options.haveAccount": "Hai un account Omnesis?",
    "chrome.options.accountHint": "Gli account sono solo su invito. Accedi con Google o una passkey.",
    "chrome.options.signIn": "Accedi a Omnesis",
    "chrome.options.chooseGateway": "Scegli il tuo gateway",
    "chrome.options.verifyDevicePrompt": "Apri Omnesis su un dispositivo che già usi e approva questo browser solo se il codice corrisponde:",
    "chrome.options.waitingApproval": "In attesa della tua approvazione…",
    "chrome.options.codesMatch": "I codici corrispondono — continua",
    "chrome.options.cancelSignIn": "Annulla accesso",
    "chrome.options.keepTabOpen": "Tieni aperta questa scheda finché la connessione non termina.",
    "chrome.options.profileNameTitle": "Nome di questo profilo Chrome",
    "chrome.options.profileLabelInput": "Nome profilo",
    "chrome.options.profilePlaceholder": "Chrome Lavoro",
    "chrome.options.profileHint": "Mostrato accanto alle pagine acquisite da questo profilo Chrome. Esempio: Chrome Lavoro, Chrome Personale.",
    "chrome.options.profileMissing": "Aggiungi un nome così Omnesis sa quale profilo Chrome ha acquisito ciascuna pagina.",
    "chrome.options.saveProfileName": "Salva nome profilo",
    "chrome.options.disclosureTitle": "Acquisizione browser",
    "chrome.options.disclosureP1": "Omnesis acquisisce il contenuto leggibile, l'URL e il titolo delle pagine HTTPS che leggi, insieme agli orari di visita, al tempo di permanenza attivo e al nome di questo profilo Chrome. Può includere pagine a cui hai effettuato l'accesso. Le acquisizioni vanno solo al gateway che scegli.",
    "chrome.options.disclosureP2": "Gli screenshot delle pagine sono disattivati se non li abiliti nelle Impostazioni. Quando sono attivi, salvano la parte visibile di ogni pagina acquisita senza oscuramento.",
    "chrome.options.disclosureP3Prefix": "Le finestre in incognito, le pagine di accesso e i siti esclusi non vengono mai acquisiti. Puoi mettere in pausa l'acquisizione, escludere siti o disabbinare in qualsiasi momento.",
    "chrome.options.privacyPolicy": "Informativa sulla privacy",
    "chrome.options.storageSummary": "Archiviazione e privacy",
    "chrome.options.storageBody": "L'acquisizione inizia dopo che una pagina resta attiva per almeno cinque secondi. Le acquisizioni attendono in una coda locale limitata per i nuovi tentativi. La credenziale del gateway, l'ID stabile del dispositivo browser, la coda e lo stato di consegna recente sono salvati localmente in questo profilo Chrome. Le impostazioni di acquisizione, inclusi gli screenshot delle pagine, sono salvate sul tuo gateway e condivise dai browser abbinati.",
    "chrome.options.captureConsent": "Ho capito e voglio avviare l'acquisizione browser.",
    "chrome.options.startCapturing": "Avvia acquisizione",
    "chrome.options.back": "Indietro",
    "chrome.options.unpairedAccessWarn": "L'accesso alle pagine di Chrome è ancora concesso, ma l'acquisizione è inattiva finché non è abbinato.",
    "chrome.options.removeHttpsAccess": "Rimuovi accesso alle pagine HTTPS",
    "chrome.options.excludedSitesTitle": "Siti esclusi",
    "chrome.options.excludedSitesDesc": "Questi siti non vengono mai acquisiti. I sottodomini sono inclusi e le esclusioni valgono per ogni browser connesso a questo gateway.",
    "chrome.options.addDomainLabel": "Aggiungi un dominio",
    "chrome.options.exclusionPurge": "Elimina anche le pagine già acquisite da questo dominio",
    "chrome.options.excludeDomainBtn": "Escludi dominio",
    "chrome.options.exclusionsEmpty": "Nessun dominio ancora escluso.",
    "chrome.options.exclusionsUnpaired": "Abbina questo browser per gestire le esclusioni condivise dai tuoi browser abbinati.",
    "chrome.options.exclusionsLoading": "Le impostazioni di acquisizione non sono ancora state caricate dal gateway.",
    "chrome.options.screenshotsTitle": "Screenshot delle pagine",
    "chrome.options.screenshotsDesc": "Quando è attivo, ogni browser abbinato al tuo gateway salva anche uno screenshot della parte visibile di ogni pagina che acquisisce e Omnesis lo mostra come anteprima della pagina. Gli screenshot non vengono oscurati come il testo acquisito: tutto ciò che appare sullo schermo è nell'immagine. Ogni screenshot viene eliminato con la sua pagina. Disattivo finché non lo attivi. Chrome consente a un'estensione di acquisire screenshot solo con accesso a tutti i siti, quindi l'attivazione chiede a Chrome quel permesso in questo browser; ogni altro browser abbinato lo chiede una volta, qui.",
    "chrome.options.allowScreenshotsBrowser": "Consenti screenshot in questo browser",
    "chrome.options.setupGateway": "Gateway: {url}",
    "chrome.options.accountConsentError": "Leggi l'informativa sull'acquisizione e conferma di voler avviare l'acquisizione browser.",
    "chrome.options.signInFailed": "Accesso non riuscito: {error}",
    "chrome.options.connectingGateway": "Connessione a {name}…",
    "chrome.options.approveBrowserInfo": "Approva questo browser su un dispositivo che già usi.",
    "chrome.options.approvedConfirmCode": "Approvato. Conferma che questo è il codice che hai confrontato sull'altro dispositivo.",
    "chrome.options.confirmCodesMatched": "Conferma che i codici corrispondono per completare la connessione.",
    "chrome.options.signInWindowInfo": "Accedi con Google o una passkey nella finestra di Omnesis.",
    "chrome.options.noGatewaysError": "Questo account non ha gateway. Connetti il tuo gateway a questo account Omnesis, poi riprova.",
    "chrome.options.gatewayOnline": "Online",
    "chrome.options.gatewayOffline": "Offline",
    "chrome.options.chooseGatewayInfo": "Scegli il gateway a cui connettere questo browser.",
    "chrome.options.chooseCaptureSettings": "Scegli le impostazioni di acquisizione per completare la connessione.",
    "chrome.options.couldNotContinue": "Impossibile continuare: {error}",
    "chrome.options.enterPairingCode": "Inserisci il codice di abbinamento dal tuo gateway.",
    "chrome.options.enterProfileName": "Inserisci il nome di questo profilo Chrome.",
    "chrome.options.profileNameTooLong": "Il nome del profilo Chrome è troppo lungo.",
    "chrome.options.startingCapture": "Avvio acquisizione browser…",
    "chrome.options.pairedGrantBelow": "{warning}. Concedi l'accesso alle pagine HTTPS qui sotto.",
    "chrome.options.pairedDone": "Abbinato. Puoi chiudere questa pagina.",
    "chrome.pairing.wrongKind": "Questo codice è per un altro tipo di dispositivo. In Omnesis apri Sorgenti, aggiungi Web Pages per ottenere un codice per questo browser, poi inserisci qui quel codice.",
    "chrome.options.couldNotStartCapture": "Impossibile avviare l'acquisizione: {error}",
    "chrome.options.setupCancelled": "Configurazione connessione annullata. Scegli di nuovo come connetterti.",
    "chrome.options.couldNotLoadConnection": "Impossibile caricare le impostazioni di connessione: {error}",
    "chrome.options.profileSaved": "Nome profilo Chrome salvato.",
    "chrome.options.couldNotSaveProfile": "Impossibile salvare il nome profilo: {error}",
    "chrome.options.unpairPermWarn": "Disabbinato, ma Chrome non è riuscito a rimuovere l'accesso alle pagine: {warning}. Rimuovilo nelle impostazioni di accesso ai siti dell'estensione.",
    "chrome.options.unpairedOk": "Disabbinato. L'estensione smetterà di inviare finché non riabbini.",
    "chrome.options.unpairFailed": "Disabbinamento non riuscito: {error}",
    "chrome.options.revokePermWarn": "Chrome non è riuscito a rimuovere l'accesso alle pagine: {warning}. Rimuovilo nelle impostazioni di accesso ai siti dell'estensione.",
    "chrome.options.httpsRemoved": "Accesso alle pagine HTTPS rimosso.",
    "chrome.options.couldNotRemoveAccess": "Impossibile rimuovere l'accesso alle pagine: {error}",
    "chrome.options.httpsGranted": "Accesso alle pagine HTTPS concesso. Ricarica le pagine già aperte per iniziare a osservarle.",
    "chrome.options.couldNotGrantAccess": "Impossibile concedere l'accesso alle pagine: {error}",
    "chrome.options.removeBtn": "Rimuovi",
    "chrome.options.couldNotUpdateExclusions": "Impossibile aggiornare le esclusioni: {error}",
    "chrome.options.domainNoLongerExcluded": "{domain} non è più escluso in nessun browser abbinato.",
    "chrome.options.invalidDomain": '"{value}" non è un dominio valido.',
    "chrome.options.domainExcludedPurged": {
      one: "{domain} è escluso in ogni browser abbinato; {count} pagina acquisita eliminata.",
      other: "{domain} è escluso in ogni browser abbinato; {count} pagine acquisite eliminate."
    },
    "chrome.options.domainExcluded": "{domain} è escluso in ogni browser abbinato.",
    "chrome.options.signInCancelled": "Accesso annullato. Chiudi la finestra di accesso se è ancora aperta.",
    "chrome.options.couldNotLoadSettings": "Impossibile caricare le impostazioni dell'estensione: {error}. Ricarica l'estensione e questa pagina, poi riprova.",
    // Chrome options actions & screenshots
    "chrome.actions.couldNotSavePairing": "l'estensione non è riuscita a salvare l'abbinamento",
    "chrome.actions.couldNotSaveProfile": "l'estensione non è riuscita a salvare il nome profilo",
    "chrome.actions.couldNotActivateCapture": "l'estensione non è riuscita ad attivare l'acquisizione delle pagine",
    "chrome.screenshots.hintUnpaired": "Abbina questo browser per cambiare questa impostazione per i tuoi browser abbinati.",
    "chrome.screenshots.hintUnsupported": "Il tuo gateway richiede un aggiornamento prima di poter attivare gli screenshot delle pagine.",
    "chrome.screenshots.hintUnavailable": "Il tuo gateway non può salvare screenshot in questo momento, quindi non ne vengono acquisiti.",
    "chrome.screenshots.hintNeedPermission": "Gli screenshot sono attivi per i tuoi browser abbinati, ma Chrome non ha consentito a questo browser di acquisirli.",
    "chrome.screenshots.hintDefault": "Questa impostazione è condivisa da ogni browser abbinato a questo gateway. Chrome chiede a ciascun browser il permesso di acquisire screenshot.",
    "chrome.screenshots.allowOk": "Questo browser ora acquisisce gli screenshot delle pagine.",
    "chrome.screenshots.allowDenied": "Chrome non ha consentito gli screenshot in questo browser.",
    "chrome.screenshots.toggleDenied": "Chrome non ha consentito gli screenshot in questo browser, quindi non sono stati attivati.",
    "chrome.screenshots.couldNotChange": "Impossibile modificare gli screenshot: {error}",
    "chrome.screenshots.enabledOk": "Ogni browser abbinato ora salva uno screenshot di ogni pagina che acquisisce.",
    "chrome.screenshots.disabledOk": "I browser abbinati non salvano più gli screenshot delle pagine. Quelli già salvati restano con le rispettive pagine.",
    // Chrome notes & find HTML + panels
    "chrome.find.brandSub": "Indice personale",
    "chrome.find.inputAria": "Cerca in Omnesis",
    "chrome.find.inputPlaceholder": "Cosa stai cercando?",
    "chrome.find.searchAria": "Cerca",
    "chrome.find.agentSearchAria": "Cerca in modalità agente",
    "chrome.find.opening": "Apertura ricerca…",
    "chrome.find.openSettings": "Apri impostazioni",
    "chrome.find.agentAuto": "Modalità agente attivata automaticamente",
    "chrome.find.agentRequested": "Modalità agente attiva",
    "chrome.find.resultsAria": "Risultati di ricerca",
    "chrome.find.footerHint": "↑ ↓ per scegliere · Invio per aprire · Ctrl / ⌘ + Invio per una nuova copia.",
    "chrome.find.couldNotOpenResult": "Impossibile aprire questo risultato",
    "chrome.find.unavailableGateway": "La ricerca non è disponibile su questo gateway.",
    "chrome.find.unavailable": "La ricerca non è disponibile. Verifica la connessione al gateway e la modalità sperimentale.",
    "chrome.find.activityPrefix": "Omnesis · {activity}",
    "chrome.find.searching": "Ricerca in Omnesis…",
    "chrome.find.interrupted": "Ricerca interrotta. I risultati sono conservati; cerca di nuovo per continuare.",
    "chrome.find.emptyPrompt": "Trova qualcosa che ricordi.",
    "chrome.find.notSavedPressEnter": "Questa ricerca non è più salvata nel browser. Premi Invio per cercare di nuovo.",
    "chrome.find.pressEnter": "Premi Invio per cercare.",
    "chrome.find.noResults": "Nessun link del browser trovato. Prova una query diversa.",
    "chrome.find.resultsSummary": {
      one: "{count} risultato · ↑ ↓ per scegliere · Invio per aprire",
      other: "{count} risultati · ↑ ↓ per scegliere · Invio per aprire"
    },
    "chrome.find.openTabBadge": "Scheda aperta",
    "chrome.find.fromEvidence": "Da {titles}",
    "chrome.find.gatewayUnavailable": "Gateway non disponibile",
    "chrome.find.searchFailed": "Ricerca non riuscita",
    "chrome.find.searchFailedRetry": "Ricerca non riuscita. Riprova.",
    "chrome.notes.opening": "Apertura della nota…",
    "chrome.notes.newNoteBtn": "Nuova nota",
    "chrome.notes.editSavedLabel": "Modifica nota salvata",
    "chrome.notes.originalAttachedHint": "La pagina originale e il brano selezionato restano allegati.",
    "chrome.notes.saveChanges": "Salva modifiche",
    "chrome.notes.discardChanges": "Scarta modifiche",
    "chrome.notes.editsKeptHint": "Ctrl / ⌘ + Invio per salvare. Le modifiche sono conservate in questo browser.",
    "chrome.notes.selectedPassage": "Brano selezionato",
    "chrome.notes.yourNote": "La tua nota",
    "chrome.notes.notePlaceholder": "Cosa vorresti ricordare?",
    "chrome.notes.saveToOmnesis": "Salva in Omnesis",
    "chrome.notes.discardDraft": "Scarta bozza",
    "chrome.notes.draftsKeptHint": "Ctrl / ⌘ + Invio per salvare. Le bozze sono conservate in questo browser.",
    "chrome.notes.unsupported": "Racconta a Omnesis non è disponibile su questo gateway. La bozza è conservata.",
    "chrome.notes.disabled": "Racconta a Omnesis non è disponibile. Verifica la connessione al gateway e la modalità sperimentale. La bozza è conservata.",
    "chrome.notes.pendingSync": {
      one: "{count} nota in attesa di sincronizzazione. Conservata al sicuro in questo browser.",
      other: "{count} note in attesa di sincronizzazione. Conservate al sicuro in questo browser."
    },
    "chrome.notes.saved": "Salvata in Omnesis.",
    "chrome.notes.writePrompt": "Scrivi una nota su questa pagina.",
    "chrome.notes.editUnsent": "Modifica nota non inviata: {title}",
    "chrome.notes.reopenFailed": "Impossibile riaprire la nota non inviata.",
    "chrome.notes.extensionUnavailable": "L'estensione non è disponibile. Riapri questo pannello per continuare.",
    "chrome.notes.charsOver": "{count} caratteri oltre il limite. Accorcia la nota o la citazione.",
    "chrome.notes.charsLeft": "{count} caratteri rimanenti, inclusi pagina e citazione",
    "chrome.notes.draftNotSaved": "Impossibile salvare la bozza. Tieni aperto questo pannello e riprova.",
    "chrome.notes.draftDiscarded": "Bozza scartata. Usa la scorciatoia, il menu della pagina o il popup per iniziare una nuova nota.",
    "chrome.notes.draftNotDiscarded": "La tua bozza non è stata scartata.",
    "chrome.notes.notSavedDraftKept": "La nota non è stata salvata. La bozza è conservata.",
    "chrome.notes.notSentDraftKept": "La nota non è stata inviata. La bozza è conservata.",
    "chrome.notes.savedOnPage": "Note salvate su questa pagina",
    "chrome.notes.editKeptRetry": "La modifica è conservata. Riprova.",
    "chrome.notes.savedUnavailable": "Le note salvate non sono disponibili. La modifica è conservata.",
    "chrome.notes.editBrowserSaveFailed": "Impossibile salvare la modifica in questo browser. Tieni aperto questo pannello e riprova.",
    "chrome.notes.changesSaved": "Modifiche salvate in Omnesis.",
    "chrome.notes.editNotSent": "La modifica non è stata inviata. Riprova.",
    "chrome.notes.newNoteConnectFailed": "Impossibile aprire una nuova nota. Verifica la connessione al gateway e riprova.",
    "chrome.notes.newNoteFailed": "Impossibile aprire una nuova nota. Riprova.",
    "chrome.notes.unpairCheckError": "Impossibile verificare le note non inviate. Riprova a disabbinare.",
    "chrome.notes.unpairConfirm": "Disabbinare elimina le bozze, le modifiche non salvate e le note non inviate di questo browser. Le note salvate restano in Omnesis. Disabbinare?"
  };

  // src/i18n/index.ts
  var CATALOGS = { en, it };
  function resolveExtensionLocale() {
    const globalOverride = globalThis.__OMNESIS_EXTENSION_LOCALE__;
    const runtimeApi = globalThis.browser ?? globalThis.chrome;
    const uiLanguage = runtimeApi?.i18n?.getUILanguage?.();
    const nav = globalThis.navigator;
    return negotiateLocale([
      globalOverride,
      uiLanguage,
      ...nav?.languages ?? [],
      nav?.language,
      DEFAULT_LOCALE
    ]);
  }
  function et(key, params, locale = resolveExtensionLocale()) {
    const entry = CATALOGS[locale]?.[key] ?? en[key];
    const template = typeof entry === "string" ? entry : pluralForm(locale, typeof params?.count === "number" ? params.count : 0, entry);
    return params ? interpolate(template, params) : template;
  }
  function applyDocumentTranslations(doc, locale = resolveExtensionLocale()) {
    if (doc.documentElement) {
      doc.documentElement.lang = locale;
    }
    for (const el of doc.querySelectorAll("[data-i18n]")) {
      const key = el.getAttribute("data-i18n");
      if (key && key in en) el.textContent = et(key, void 0, locale);
    }
    for (const el of doc.querySelectorAll("[data-i18n-attr]")) {
      const spec = el.getAttribute("data-i18n-attr");
      if (!spec) continue;
      for (const pair of spec.split(",")) {
        const [attr, key] = pair.split(":");
        if (attr && key && key in en) {
          el.setAttribute(attr.trim(), et(key.trim(), void 0, locale));
        }
      }
    }
  }

  // src/safari/popup-view.ts
  var PAUSE_ONE_HOUR_MS = 60 * 60 * 1e3;
  function siteOf(pageUrl) {
    if (!pageUrl) return "";
    try {
      const url = new URL(pageUrl);
      return url.protocol === "https:" ? normalizeCaptureDomain(url.hostname) : "";
    } catch {
      return "";
    }
  }
  var GATEWAY_STATE_REASONS = /* @__PURE__ */ new Set([
    "paused",
    "excluded-domain",
    "unpaired",
    "no-policy"
  ]);
  function coveredBy(domain, excluded) {
    return excluded.find((entry) => domain === entry || domain.endsWith(`.${entry}`)) ?? null;
  }
  function timeOfDay(at, locale) {
    return new Date(at).toLocaleTimeString(locale === "en" ? [] : locale, {
      hour: "numeric",
      minute: "2-digit"
    });
  }
  function popupModel(status, pageUrl, now, page = "unknown") {
    const locale = resolveExtensionLocale();
    const none = { site: null, showPause: false, showResume: false };
    if (!status) {
      return {
        state: "loading",
        headline: et("safari.checking", void 0, locale),
        detail: "",
        footnote: "",
        ...none
      };
    }
    if (!status.paired) {
      return {
        state: "unpaired",
        headline: et("safari.unpairedHeadline", void 0, locale),
        detail: et("safari.unpairedDetail", void 0, locale),
        footnote: "",
        ...none
      };
    }
    const domain = siteOf(pageUrl);
    const excludedBy = domain ? coveredBy(domain, status.excludedDomains) : null;
    const site = domain ? { domain: excludedBy ?? domain, excluded: excludedBy !== null } : null;
    const waiting = status.queued > 0 ? et("safari.queuedWaiting", { count: status.queued }, locale) : "";
    const last = status.lastCapturedAt !== void 0 && now - status.lastCapturedAt < 24 * 60 * 60 * 1e3 ? et("safari.lastSavedAt", { time: timeOfDay(status.lastCapturedAt, locale) }, locale) : "";
    const footnote = [waiting, last].filter(Boolean).join(" ");
    if (!status.policyKnown) {
      return {
        state: "waiting",
        headline: et("safari.waitingPolicyHeadline", void 0, locale),
        detail: et("safari.waitingPolicyDetail", { gatewayHost: status.gatewayHost }, locale),
        footnote,
        site: null,
        showPause: false,
        showResume: false
      };
    }
    if (status.paused) {
      return {
        state: "paused",
        headline: et("safari.pausedHeadline", void 0, locale),
        detail: status.pausedUntil !== void 0 ? et("safari.pausedUntil", { time: timeOfDay(status.pausedUntil, locale) }, locale) : et("safari.pausedIndefinite", void 0, locale),
        footnote,
        site,
        showPause: false,
        showResume: true
      };
    }
    if (status.refused) {
      return {
        state: "waiting",
        headline: et("safari.refusedHeadline", void 0, locale),
        detail: et("safari.refusedDetail", void 0, locale),
        footnote,
        site,
        showPause: false,
        showResume: false
      };
    }
    if (!status.reachable) {
      return {
        state: "waiting",
        headline: et("safari.unreachableHeadline", void 0, locale),
        detail: et("safari.unreachableDetail", { gatewayHost: status.gatewayHost }, locale),
        footnote,
        site,
        showPause: true,
        showResume: false
      };
    }
    const capturing = { footnote, site, showPause: true, showResume: false };
    if (site?.excluded) {
      return {
        state: "capturing",
        headline: et("safari.siteExcludedHeadline", void 0, locale),
        detail: et("safari.connectedTo", { gatewayHost: status.gatewayHost }, locale),
        ...capturing
      };
    }
    if (site && page === "absent") {
      return {
        state: "blocked",
        headline: et("safari.blockedHeadline", void 0, locale),
        detail: et("safari.blockedDetail", void 0, locale),
        ...capturing
      };
    }
    if (site && page !== "unknown" && page !== "absent" && page.state === "excluded" && !(page.reason && GATEWAY_STATE_REASONS.has(page.reason))) {
      return {
        state: "capturing",
        headline: et("safari.pageExcludedHeadline", void 0, locale),
        detail: page.reason === "sensitive-field" ? et("safari.sensitiveFieldDetail", void 0, locale) : et("safari.connectedTo", { gatewayHost: status.gatewayHost }, locale),
        ...capturing
      };
    }
    return {
      state: "capturing",
      headline: et("safari.capturingHeadline", void 0, locale),
      detail: et("safari.connectedTo", { gatewayHost: status.gatewayHost }, locale),
      ...capturing
    };
  }
  async function startPopup(deps) {
    const { document: doc } = deps;
    applyDocumentTranslations(doc);
    const byId = (id) => {
      const node = doc.getElementById(id);
      if (!node) throw new Error(`popup markup is missing #${id}`);
      return node;
    };
    const headline = byId("headline");
    const detail = byId("detail");
    const footnote = byId("footnote");
    const error = byId("error");
    const siteCard = byId("site");
    const siteDomain = byId("site-domain");
    const siteToggle = byId("site-toggle");
    const pauseCard = byId("pause");
    const pauseHour = byId("pause-hour");
    const pauseOpen = byId("pause-open");
    const resume = byId("resume");
    const buttons = [siteToggle, pauseHour, pauseOpen, resume];
    const pageUrl = await deps.activePageUrl().catch(() => void 0);
    const page = await deps.pageCapture().then(
      (answer) => answer ?? "absent",
      () => "absent"
    );
    let model = popupModel(null, pageUrl, deps.now(), page);
    function render(status) {
      model = popupModel(status, pageUrl, deps.now(), page);
      doc.body.dataset["state"] = model.state;
      headline.textContent = model.headline;
      detail.textContent = model.detail;
      footnote.textContent = model.footnote;
      siteCard.hidden = model.site === null;
      if (model.site) {
        siteDomain.textContent = model.site.domain;
        siteToggle.textContent = model.site.excluded ? et("safari.includeSite") : et("safari.excludeSite");
      }
      pauseCard.hidden = !model.showPause && !model.showResume;
      pauseHour.hidden = !model.showPause;
      pauseOpen.hidden = !model.showPause;
      resume.hidden = !model.showResume;
    }
    async function run(message) {
      error.hidden = true;
      for (const button of buttons) button.disabled = true;
      try {
        const ack = await deps.send(message);
        if (ack?.ok) render(ack.status);
        else {
          error.textContent = ack?.reason ?? et("safari.appNoAnswer");
          error.hidden = false;
        }
      } catch {
        error.textContent = et("safari.appNoAnswer");
        error.hidden = false;
      } finally {
        for (const button of buttons) button.disabled = false;
      }
    }
    siteToggle.addEventListener("click", () => {
      if (!model.site) return;
      void run({
        type: model.site.excluded ? "safari-include" : "safari-exclude",
        domain: model.site.domain
      });
    });
    pauseHour.addEventListener("click", () => {
      void run({ type: "safari-set-pause", until: deps.now() + PAUSE_ONE_HOUR_MS });
    });
    pauseOpen.addEventListener("click", () => {
      void run({ type: "safari-set-pause", until: null });
    });
    resume.addEventListener("click", () => {
      void run({ type: "safari-resume" });
    });
    render(null);
    await run({ type: "safari-status" });
  }

  // src/safari/popup.ts
  var api = globalThis.browser ?? chrome;
  var PAGE_ANSWER_TIMEOUT_MS = 1500;
  async function activeTab() {
    return (await api.tabs.query({ active: true, currentWindow: true }))[0];
  }
  void startPopup({
    document,
    send: (message) => api.runtime.sendMessage(message),
    activePageUrl: async () => (await activeTab())?.url,
    pageCapture: async () => {
      const tabId = (await activeTab())?.id;
      if (tabId === void 0) return void 0;
      return messageWithTimeout(
        api.tabs.sendMessage(tabId, CAPTURE_STATUS_MESSAGE),
        PAGE_ANSWER_TIMEOUT_MS
      );
    },
    now: () => Date.now()
  });
})();
