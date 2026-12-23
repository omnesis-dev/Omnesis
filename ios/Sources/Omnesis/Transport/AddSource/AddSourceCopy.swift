// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// swiftlint:disable line_length

import Foundation

/// The words of adding a source and of signing in to one again. Each reads its
/// translation from `Localizable.xcstrings`, keyed by the English text.
enum AddSourceCopy {
    static var title: String {
        NSLocalizedString("Add a source", comment: "")
    }

    static var filter: String {
        NSLocalizedString("Filter sources…", comment: "")
    }

    static func noMatch(_ filter: String) -> String {
        String(format: NSLocalizedString("No sources match \"%@\".", comment: ""), filter)
    }

    static var experimental: String {
        NSLocalizedString("Experimental", comment: "")
    }

    static var noCollectorTitle: String {
        NSLocalizedString("No collector connected", comment: "")
    }

    static var noCollectorBody: String {
        NSLocalizedString(
            "Sources are advertised by a running collector. Start one and it will pair with this gateway automatically.",
            comment: ""
        )
    }

    static func tileAccounts(_ count: String) -> String {
        String(format: NSLocalizedString("%@ configured", comment: ""), count)
    }

    static func tileAccountsPaused(_ count: String, _ paused: String) -> String {
        String(format: NSLocalizedString("%1$@ configured · %2$@ paused", comment: ""), count, paused)
    }

    static func tileSingle(_ count: String) -> String {
        String(format: NSLocalizedString("%@ configured · set up on another device", comment: ""), count)
    }

    static func tilePaused(_ host: String) -> String {
        String(format: NSLocalizedString("resume · paused on %@", comment: ""), host)
    }

    static func tileJoin(_ host: String) -> String {
        String(format: NSLocalizedString("join · configured on %@", comment: ""), host)
    }

    static func tileEnable(_ mode: String) -> String {
        String(format: NSLocalizedString("enable %@ mode", comment: ""), mode)
    }

    static func tileConfigured(_ host: String) -> String {
        String(format: NSLocalizedString("configured on %@", comment: ""), host)
    }

    static func alreadySetUp(_ name: String, _ host: String) -> String {
        String(format: NSLocalizedString("%1$@ is already set up on %2$@ — it supports one account.", comment: ""), name, host)
    }

    static func exclusiveBanner(_ name: String, _ id: String, _ host: String) -> String {
        String(format: NSLocalizedString("%1$@ (%2$@) lives on %3$@, and its type allows one host at a time.", comment: ""), name, id, host)
    }

    static func pickComputer(_ name: String) -> String {
        String(format: NSLocalizedString("Multiple collectors host %@. Pick one:", comment: ""), name)
    }

    static func joinHint(_ name: String, _ id: String, _ host: String, _ mode: String) -> String {
        String(
            format: NSLocalizedString("%1$@ (%2$@) is configured on %3$@, %4$@. Pick the device to join from:", comment: ""),
            name,
            id,
            host,
            mode
        )
    }

    static var orUpdateMember: String {
        NSLocalizedString("Or update an existing member's device settings:", comment: "")
    }

    static func configureName(_ name: String) -> String {
        String(format: NSLocalizedString("Configure %@", comment: ""), name)
    }

    static func joinFrom(_ name: String) -> String {
        String(format: NSLocalizedString("Join from %@", comment: ""), name)
    }

    static func memberConfigureHint(_ name: String) -> String {
        String(
            format: NSLocalizedString(
                "%@ keeps these settings separately on each collector. Pick the collector to configure:",
                comment: ""
            ),
            name
        )
    }

    static func enableModeHint(_ name: String, _ mode: String) -> String {
        String(
            format: NSLocalizedString(
                "%1$@ was stored before %2$@ mode was enabled. Omnesis will adopt its existing history before another collector can join.",
                comment: ""
            ),
            name,
            mode
        )
    }

    static func enableModeBtn(_ mode: String) -> String {
        String(format: NSLocalizedString("Enable %@ mode", comment: ""), mode)
    }

    static func pausedBanner(_ name: String, _ id: String, _ host: String) -> String {
        String(format: NSLocalizedString("%1$@ (%2$@) is configured on %3$@, and paused.", comment: ""), name, id, host)
    }

    static func pausedHint(_ host: String) -> String {
        String(format: NSLocalizedString("Resume it and %@ starts syncing it again on the next cycle.", comment: ""), host)
    }

    static var resume: String {
        NSLocalizedString("Resume", comment: "")
    }

    static var pathHint: String {
        NSLocalizedString("An absolute path, or one starting with ~ for your home directory.", comment: "")
    }

    static var proceed: String {
        NSLocalizedString("Continue", comment: "")
    }

    static var back: String {
        NSLocalizedString("Back", comment: "")
    }

    static func joinHandoff(_ name: String) -> String {
        String(format: NSLocalizedString("Sync hands off to whichever machine is awake; %@ needs its own sign-in.", comment: ""), name)
    }

    static func joinReplicated(_ name: String) -> String {
        String(format: NSLocalizedString("%@ syncs its own copy alongside the others.", comment: ""), name)
    }

    static func joinPartitioned(_ name: String) -> String {
        String(format: NSLocalizedString("%@ contributes its own stream.", comment: ""), name)
    }

    static var moreSettings: String {
        NSLocalizedString("More settings (optional)", comment: "")
    }

    static var moreSettingsHint: String {
        NSLocalizedString(
            "Chosen now, they apply from the first sync. Every setting can also be changed later from the source's Settings.",
            comment: ""
        )
    }

    static func paramRequired(_ label: String) -> String {
        String(format: NSLocalizedString("%@ is required", comment: ""), label)
    }

    static var paramInvalid: String {
        NSLocalizedString("Invalid value", comment: "")
    }

    static func discovering(_ name: String) -> String {
        String(format: NSLocalizedString("Discovering %@ accounts…", comment: ""), name)
    }

    static var foundOne: String {
        NSLocalizedString("Found 1 account.", comment: "")
    }

    static func foundMany(_ count: String) -> String {
        String(format: NSLocalizedString("Found %@ accounts. Pick the ones to add.", comment: ""), count)
    }

    static func signInCovers(_ count: String, _ name: String) -> String {
        String(
            format: NSLocalizedString("This sign-in covers %1$@ %2$@ accounts not added yet. Pick the ones to add.", comment: ""),
            count,
            name
        )
    }

    static func alreadyList(_ list: String) -> String {
        String(format: NSLocalizedString("Already configured: %@", comment: ""), list)
    }

    static func connectDifferent(_ name: String) -> String {
        String(format: NSLocalizedString("+ Connect a different %@ account", comment: ""), name)
    }

    static func addedTitle(_ name: String) -> String {
        String(format: NSLocalizedString("%@ added.", comment: ""), name)
    }

    static var addedTail: String {
        NSLocalizedString("Sync will run on the next cycle.", comment: "")
    }

    static func joinedTitle(_ device: String, _ id: String) -> String {
        String(format: NSLocalizedString("%1$@ joined %2$@", comment: ""), device, id)
    }

    static func updatedTitle(_ id: String, _ device: String) -> String {
        String(format: NSLocalizedString("Updated %1$@ on %2$@.", comment: ""), id, device)
    }

    static var updatedTail: String {
        NSLocalizedString("Its next sync uses that collector's local settings.", comment: "")
    }

    static func resumedTitle(_ id: String) -> String {
        String(format: NSLocalizedString("Resumed %@.", comment: ""), id)
    }

    static func resumedTail(_ host: String) -> String {
        String(format: NSLocalizedString("%@ syncs it again on the next cycle.", comment: ""), host)
    }

    static func refusedTitle(_ id: String) -> String {
        String(format: NSLocalizedString("Left %@ alone.", comment: ""), id)
    }

    static var addAnother: String {
        NSLocalizedString("Add another source", comment: "")
    }

    static var done: String {
        NSLocalizedString("Done", comment: "")
    }

    static var errorFallback: String {
        NSLocalizedString("Something went wrong.", comment: "")
    }

    static var guideTitle: String {
        NSLocalizedString("Companion setup", comment: "")
    }

    static var guideUnavailable: String {
        NSLocalizedString(
            "This gateway does not provide a supported setup guide. Update Omnesis on the gateway before continuing.",
            comment: ""
        )
    }
}

/// Credentials and the sign-in itself.
extension AddSourceCopy {
    static func credsTitle(_ provider: String) -> String {
        String(format: NSLocalizedString("%@ credentials", comment: ""), provider)
    }

    static func credsStep(_ step: String, _ total: String) -> String {
        String(format: NSLocalizedString("Step %1$@ of %2$@", comment: ""), step, total)
    }

    static var credsPasteTitle: String {
        NSLocalizedString("Paste the credentials", comment: "")
    }

    static var credsCollectOnly: String {
        NSLocalizedString(
            "Stored under the account they turn out to belong to, once verified — nothing is written until then.",
            comment: ""
        )
    }

    static var credsStart: String {
        NSLocalizedString("Start", comment: "")
    }

    static var credsHave: String {
        NSLocalizedString("I have my credentials", comment: "")
    }

    static var credsSaving: String {
        NSLocalizedString("Saving...", comment: "")
    }

    static var credsSave: String {
        NSLocalizedString("Save credentials", comment: "")
    }

    static func credsInvalid(_ label: String) -> String {
        String(format: NSLocalizedString("%@ has invalid format", comment: ""), label)
    }

    static var close: String {
        NSLocalizedString("Close", comment: "")
    }

    static var starting: String {
        NSLocalizedString("Starting authentication flow…", comment: "")
    }

    static var waiting: String {
        NSLocalizedString("Waiting for provider instructions…", comment: "")
    }

    static func completeProvider(_ provider: String) -> String {
        String(format: NSLocalizedString("Complete %@ sign-in to continue.", comment: ""), provider)
    }

    static func scanWith(_ provider: String) -> String {
        String(format: NSLocalizedString("Scan this code with %@", comment: ""), provider)
    }

    static func linkedDevices(_ provider: String) -> String {
        String(format: NSLocalizedString("Open %@ on your phone and use its linked-devices setting.", comment: ""), provider)
    }

    static var copyPayload: String {
        NSLocalizedString("copy payload", comment: "")
    }

    static var loopbackMachine: String {
        NSLocalizedString("the collector's computer", comment: "")
    }

    static func loopbackTitle(_ machine: String) -> String {
        String(format: NSLocalizedString("Finish this sign-in on %@", comment: ""), machine)
    }

    static var copyLink: String {
        NSLocalizedString("Copy link", comment: "")
    }

    static var linkCopied: String {
        NSLocalizedString("Link copied. Open it on the other computer.", comment: "")
    }

    static var continueHere: String {
        NSLocalizedString("Continue here anyway", comment: "")
    }

    static func continueHereOpen(_ machine: String) -> String {
        String(
            format: NSLocalizedString(
                "The last page will not load in this browser. When you reach it, copy its address and open it in a browser on %@.",
                comment: ""
            ),
            machine
        )
    }

    static func continueHerePaste(_ machine: String) -> String {
        String(
            format: NSLocalizedString(
                "The last page will not load in this browser. When you reach it, copy its address, then paste it below or open it in a browser on %@.",
                comment: ""
            ),
            machine
        )
    }

    static var openHere: String {
        NSLocalizedString("Open the sign-in page here", comment: "")
    }

    static var pasteLabel: String {
        NSLocalizedString("Or paste the redirect URL / code:", comment: "")
    }

    static var pastePlaceholder: String {
        NSLocalizedString("https://…?code=… — or just the code", comment: "")
    }

    static var submitCode: String {
        NSLocalizedString("Submit code", comment: "")
    }

    static var submitting: String {
        NSLocalizedString("Submitting…", comment: "")
    }

    static var codeSubmitted: String {
        NSLocalizedString("Code submitted — finishing sign-in…", comment: "")
    }

    static var codeAlready: String {
        NSLocalizedString("This flow already received a code or completed — no need to submit again.", comment: "")
    }

    static var codeEmpty: String {
        NSLocalizedString("Empty input — paste the full redirect URL or the authorization code.", comment: "")
    }

    static var codeBadUrl: String {
        NSLocalizedString(
            "That looks like a URL but could not be parsed — paste the full redirect URL including its query string.",
            comment: ""
        )
    }

    static var codeNoParam: String {
        NSLocalizedString("No `code` query parameter in that URL — paste the full redirect URL including its query string.", comment: "")
    }

    static var codeInvalid: String {
        NSLocalizedString(
            "That doesn't look like an authorization code — paste the full URL from the address bar, or just the code.",
            comment: ""
        )
    }

    static var codeDecode: String {
        NSLocalizedString("Code looks percent-encoded but could not be decoded — paste the raw code or the full redirect URL.", comment: "")
    }

    static var chooseOne: String {
        NSLocalizedString("Choose one", comment: "")
    }

    static var cancel: String {
        NSLocalizedString("Cancel", comment: "")
    }

    static var widgetFailed: String {
        NSLocalizedString("The sign-in widget failed.", comment: "")
    }

    static var widgetComplete: String {
        NSLocalizedString("Complete sign-in in the widget…", comment: "")
    }

    static var widgetOne: String {
        NSLocalizedString("Connected 1 institution. Finishing…", comment: "")
    }

    static func widgetMany(_ count: String) -> String {
        String(format: NSLocalizedString("Connected %@ institutions. Finishing…", comment: ""), count)
    }

    static func tryAgainIn(_ wait: String) -> String {
        String(format: NSLocalizedString("Try again in %@.", comment: ""), wait)
    }

    static var waitMinute: String {
        NSLocalizedString("a minute", comment: "")
    }

    static func waitMinutes(_ minutes: String) -> String {
        String(format: NSLocalizedString("about %@ minutes", comment: ""), minutes)
    }

    static var waitHour: String {
        NSLocalizedString("about an hour", comment: "")
    }

    static func waitHours(_ hours: String) -> String {
        String(format: NSLocalizedString("about %@ hours", comment: ""), hours)
    }

    static func accessUntil(_ day: String) -> String {
        String(format: NSLocalizedString("Access lasts until %@.", comment: ""), day)
    }
}

/// What needs attention.
extension AddSourceCopy {
    static func needsReauth(_ provider: String) -> String {
        String(format: NSLocalizedString("%@ needs to be re-authenticated", comment: ""), provider)
    }

    static func signInOn(_ device: String) -> String {
        String(format: NSLocalizedString("Sign in again on %@", comment: ""), device)
    }

    static func expiresSoon(_ provider: String) -> String {
        String(format: NSLocalizedString("%@ connection expires soon — reconnect to keep syncing", comment: ""), provider)
    }

    static func expiresOn(_ date: String) -> String {
        String(format: NSLocalizedString("Expires on %@", comment: ""), date)
    }

    static var collectorOffline: String {
        NSLocalizedString("The collector hosting this source is offline, so it cannot be re-authenticated right now.", comment: "")
    }

    static var refreshing: String {
        NSLocalizedString("Refreshing sources…", comment: "")
    }

    static func renewedTitle(_ provider: String) -> String {
        String(format: NSLocalizedString("%@ re-authenticated.", comment: ""), provider)
    }

    static var wrongAccountTitle: String {
        NSLocalizedString("Wrong account.", comment: "")
    }

    static var tryAgain: String {
        NSLocalizedString("Try again", comment: "")
    }

    static func remedyOn(_ summary: String, _ device: String) -> String {
        String(format: NSLocalizedString("%1$@ on %2$@", comment: ""), summary, device)
    }

    static var restartCollector: String {
        NSLocalizedString("Restart the collector.", comment: "")
    }

    static var executableLabel: String {
        NSLocalizedString("Executable running the collector", comment: "")
    }

    static var executableTitle: String {
        NSLocalizedString(
            "Add this file to the list — it is the process reading the data, not the terminal or app that started it",
            comment: ""
        )
    }

    static var itsCollector: String {
        NSLocalizedString("its collector", comment: "")
    }
}

/// Phone wording.
extension AddSourceCopy {
    static var phoneSourcesTitle: String {
        NSLocalizedString("Sources this phone collects", comment: "")
    }

    static var phoneSourcesBody: String {
        NSLocalizedString("Turn on what this phone can collect by itself.", comment: "")
    }

    static var openSource: String {
        NSLocalizedString("Open this source", comment: "")
    }

    static func notFound(_ name: String, _ device: String) -> String {
        String(
            format: NSLocalizedString(
                "%1$@ was not found on %2$@. If it needs access to your files, allow it on that computer, then try again.",
                comment: ""
            ),
            name,
            device
        )
    }

    static func allAdded(_ name: String, _ device: String) -> String {
        String(format: NSLocalizedString("Every %1$@ account found on %2$@ is already added.", comment: ""), name, device)
    }

    static var adding: String {
        NSLocalizedString("Adding the source…", comment: "")
    }

    static var checking: String {
        NSLocalizedString("Checking…", comment: "")
    }

    static var renewedTail: String {
        NSLocalizedString("Its sources continue at the next sync.", comment: "")
    }

    static func refusedMemberPaused(_ device: String) -> String {
        String(format: NSLocalizedString("Already set up on %@, but paused. Resume it from Sources.", comment: ""), device)
    }

    static func refusedMember(_ device: String) -> String {
        String(format: NSLocalizedString("Already set up on %@.", comment: ""), device)
    }

    static func refusedPaused(_ host: String, _ device: String) -> String {
        String(format: NSLocalizedString("Paused on %1$@. Resume it from Sources before adding it to %2$@.", comment: ""), host, device)
    }

    static func refusedExclusive(_ host: String) -> String {
        String(format: NSLocalizedString("Collected by %@. Only one computer can collect it at a time.", comment: ""), host)
    }

    static func nowUsesMode(_ id: String, _ mode: String) -> String {
        String(format: NSLocalizedString("%1$@ now uses %2$@ mode.", comment: ""), id, mode)
    }

    static func noHost(_ name: String) -> String {
        String(
            format: NSLocalizedString(
                "No connected computer offers %@ right now. Start the collector that hosts it, then try again.",
                comment: ""
            ),
            name
        )
    }

    static var gatewayUpdate: String {
        NSLocalizedString("Update Omnesis on the gateway to do this from the app.", comment: "")
    }

    static var unreachable: String {
        NSLocalizedString("Couldn’t reach the gateway. Check the connection and try again.", comment: "")
    }

    static var credsWhy: String {
        NSLocalizedString("Why?", comment: "")
    }

    static func credsMinutes(_ count: String) -> String {
        String(format: NSLocalizedString("Takes about %@ min.", comment: ""), count)
    }

    static func credsSavedOn(_ device: String) -> String {
        String(format: NSLocalizedString("Saved on %@, for every account of this provider.", comment: ""), device)
    }

    static var credsOpenPage: String {
        NSLocalizedString("Open the page", comment: "")
    }

    static var reconnecting: String {
        NSLocalizedString("The gateway can’t be reached right now. This screen keeps trying.", comment: "")
    }

    static var openSignIn: String {
        NSLocalizedString("Open the sign-in page", comment: "")
    }

    static var returnHere: String {
        NSLocalizedString("Come back here afterwards. This screen continues by itself.", comment: "")
    }

    static func loopbackScreenWaits(_ machine: String) -> String {
        String(
            format: NSLocalizedString(
                "The last page of this sign-in only loads on %@. Open this link in any browser there. This screen keeps waiting and continues by itself.",
                comment: ""
            ),
            machine
        )
    }

    static func loopbackWaiting(_ machine: String) -> String {
        String(format: NSLocalizedString("Waiting for the sign-in on %@…", comment: ""), machine)
    }

    static var shareLink: String {
        NSLocalizedString("Share link", comment: "")
    }

    static var shareCode: String {
        NSLocalizedString("Share the code", comment: "")
    }

    static var qrSamePhone: String {
        NSLocalizedString("If the app that scans it is on this phone, share the code to another screen and scan it there.", comment: "")
    }

    static var unsupportedStep: String {
        NSLocalizedString("This app can’t show this sign-in step. Update the app, then sign in again.", comment: "")
    }

    static var signInExpired: String {
        NSLocalizedString("This sign-in is no longer running. Start it again.", comment: "")
    }

    static var signInFailed: String {
        NSLocalizedString("The sign-in didn’t finish.", comment: "")
    }

    static var signInAgain: String {
        NSLocalizedString("Sign in again", comment: "")
    }

    static func affects(_ list: String) -> String {
        String(format: NSLocalizedString("Affects %@", comment: ""), list)
    }

    static func wrongAccount(_ resolved: String, _ expected: String) -> String {
        String(
            format: NSLocalizedString(
                "You signed in as %1$@, but this source belongs to %2$@. Sign in again and choose that account.",
                comment: ""
            ),
            resolved,
            expected
        )
    }

    static var scopeMissing: String {
        NSLocalizedString("This phone is not allowed to manage sources.", comment: "")
    }

    static var emptyBody: String {
        NSLocalizedString("Add your first source from here.", comment: "")
    }

    static var useDifferentCreds: String {
        NSLocalizedString("Change the credentials", comment: "")
    }
}

// swiftlint:enable line_length
