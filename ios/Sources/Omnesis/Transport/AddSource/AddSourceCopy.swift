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
        NSLocalizedString("Search sources", comment: "")
    }

    static func noMatch(_ filter: String) -> String {
        String(format: NSLocalizedString("No sources match \"%@\".", comment: ""), filter)
    }

    static var experimental: String {
        NSLocalizedString("Experimental", comment: "")
    }

    static var noCollectorTitle: String {
        NSLocalizedString("No computer connected", comment: "")
    }

    static var noCollectorBody: String {
        NSLocalizedString(
            "Most sources are read by a computer running Omnesis. Connect one, and what it can read shows up here.",
            comment: ""
        )
    }

    static var added: String {
        NSLocalizedString("Added", comment: "")
    }

    /// For two accounts or more.
    static func accountsAdded(_ count: Int) -> String {
        String(format: NSLocalizedString("%lld accounts added", comment: ""), count)
    }

    static var paused: String {
        NSLocalizedString("Paused", comment: "")
    }

    static var accounts: String {
        NSLocalizedString("Accounts", comment: "")
    }

    static var anotherAccount: String {
        NSLocalizedString("Add another account", comment: "")
    }

    static var anotherDevice: String {
        NSLocalizedString("Set up on another device", comment: "")
    }

    static func alreadySetUp(_ name: String, _ host: String) -> String {
        String(format: NSLocalizedString("%1$@ is already set up on %2$@. It allows one account.", comment: ""), name, host)
    }

    static func exclusiveBanner(_ name: String, _ host: String) -> String {
        String(
            format: NSLocalizedString(
                "%1$@ is already read by %2$@. Only one computer can read it at a time.",
                comment: ""
            ),
            name,
            host
        )
    }

    static func pickComputer(_ name: String) -> String {
        String(format: NSLocalizedString("Which computer should read %@?", comment: ""), name)
    }

    static func joinHint(_ name: String, _ host: String) -> String {
        String(format: NSLocalizedString("%2$@ already reads %1$@. Which device should read it too?", comment: ""), name, host)
    }

    static var orUpdateMember: String {
        NSLocalizedString("Or change its settings on a device that already reads it", comment: "")
    }

    static func configureName(_ name: String) -> String {
        String(format: NSLocalizedString("Settings on %@", comment: ""), name)
    }

    static func memberConfigureHint(_ name: String) -> String {
        String(
            format: NSLocalizedString(
                "%@ has its own settings on each device. Which one do you want to change?",
                comment: ""
            ),
            name
        )
    }

    static func enableModeHint(_ name: String) -> String {
        String(
            format: NSLocalizedString(
                "%@ is read by one computer. Let another one read it too? What is already here stays.",
                comment: ""
            ),
            name
        )
    }

    static var enableModeBtn: String {
        NSLocalizedString("Allow another computer", comment: "")
    }

    static func pausedBanner(_ name: String, _ host: String) -> String {
        String(format: NSLocalizedString("%1$@ is paused on %2$@.", comment: ""), name, host)
    }

    static func pausedHint(_ host: String) -> String {
        String(format: NSLocalizedString("Once you resume it, %@ starts reading it again.", comment: ""), host)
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
        String(format: NSLocalizedString("The computers take turns reading it. %@ needs its own sign-in.", comment: ""), name)
    }

    static func joinReplicated(_ name: String) -> String {
        String(format: NSLocalizedString("%@ reads it alongside the others.", comment: ""), name)
    }

    static func joinPartitioned(_ name: String) -> String {
        String(format: NSLocalizedString("%@ adds its own data to it.", comment: ""), name)
    }

    static var moreSettings: String {
        NSLocalizedString("More settings", comment: "")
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
        String(format: NSLocalizedString("Looking for %@ accounts…", comment: ""), name)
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
        String(format: NSLocalizedString("Already added: %@", comment: ""), list)
    }

    static func connectDifferent(_ name: String) -> String {
        String(format: NSLocalizedString("Use a different %@ account", comment: ""), name)
    }

    static func addedTitle(_ name: String) -> String {
        String(format: NSLocalizedString("%@ added", comment: ""), name)
    }

    static func connectedAs(_ account: String) -> String {
        String(format: NSLocalizedString("Connected as %@. Omnesis is reading it now.", comment: ""), account)
    }

    static var isReading: String {
        NSLocalizedString("Omnesis is reading it now.", comment: "")
    }

    static func alreadyConnected(_ account: String) -> String {
        String(format: NSLocalizedString("%@ was already connected.", comment: ""), account)
    }

    static var signInRenewed: String {
        NSLocalizedString("Its sign-in was renewed.", comment: "")
    }

    static func joinedTitle(_ device: String, _ name: String) -> String {
        String(format: NSLocalizedString("%1$@ now reads %2$@.", comment: ""), device, name)
    }

    static func updatedTitle(_ device: String) -> String {
        String(format: NSLocalizedString("Settings changed on %@.", comment: ""), device)
    }

    static var updatedTail: String {
        NSLocalizedString("They apply from its next sync.", comment: "")
    }

    static func resumedTitle(_ name: String) -> String {
        String(format: NSLocalizedString("%@ resumed.", comment: ""), name)
    }

    static func resumedTail(_ host: String) -> String {
        String(format: NSLocalizedString("%@ starts reading it again shortly.", comment: ""), host)
    }

    static func refusedTitle(_ name: String) -> String {
        String(format: NSLocalizedString("%@ was not changed.", comment: ""), name)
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
        NSLocalizedString("Set up the companion app", comment: "")
    }

    static var guideUnavailable: String {
        NSLocalizedString("This version of Omnesis has no guide for it. Update Omnesis, then try again.", comment: "")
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
        NSLocalizedString("Kept under the account they belong to, and only once they are checked.", comment: "")
    }

    static var credsStart: String {
        NSLocalizedString("Start", comment: "")
    }

    static var credsHave: String {
        NSLocalizedString("I have my credentials", comment: "")
    }

    static var credsSaving: String {
        NSLocalizedString("Saving…", comment: "")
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
        NSLocalizedString("Starting the sign-in…", comment: "")
    }

    static var waiting: String {
        NSLocalizedString("Waiting for the provider…", comment: "")
    }

    static func signInTo(_ provider: String) -> String {
        String(format: NSLocalizedString("Sign in to %@", comment: ""), provider)
    }

    static func scanWith(_ provider: String) -> String {
        String(format: NSLocalizedString("Scan this code with %@", comment: ""), provider)
    }

    static func linkedDevices(_ provider: String) -> String {
        String(format: NSLocalizedString("Open %@ on your phone and use its linked-devices setting.", comment: ""), provider)
    }

    static var copyCode: String {
        NSLocalizedString("Copy code", comment: "")
    }

    static var loopbackMachine: String {
        NSLocalizedString("the computer that reads this source", comment: "")
    }

    static var copyLink: String {
        NSLocalizedString("Copy link", comment: "")
    }

    static var copyValue: String {
        NSLocalizedString("Copy", comment: "")
    }

    static var copied: String {
        NSLocalizedString("Copied", comment: "")
    }

    static var linkCopied: String {
        NSLocalizedString("Link copied. Open it on the other computer.", comment: "")
    }

    static var pasteLabel: String {
        NSLocalizedString("Address of the last page", comment: "")
    }

    static var pastePlaceholder: String {
        NSLocalizedString("https://…?code=…", comment: "")
    }

    static var submitting: String {
        NSLocalizedString("Submitting…", comment: "")
    }

    static var codeSubmitted: String {
        NSLocalizedString("Code sent. Finishing the sign-in…", comment: "")
    }

    static var codeAlready: String {
        NSLocalizedString("This sign-in already has its code. Nothing more to paste.", comment: "")
    }

    static var codeEmpty: String {
        NSLocalizedString("Paste the whole address of the last page, or just the code.", comment: "")
    }

    static var codeBadUrl: String {
        NSLocalizedString("That address could not be read. Paste all of it, from https to the end.", comment: "")
    }

    static var codeNoParam: String {
        NSLocalizedString("There is no code in that address. Paste all of it, from https to the end.", comment: "")
    }

    static var codeInvalid: String {
        NSLocalizedString("That is not a sign-in code. Paste the whole address of the last page, or just the code.", comment: "")
    }

    static var codeDecode: String {
        NSLocalizedString("That code could not be read. Paste the whole address of the last page.", comment: "")
    }

    static var chooseOne: String {
        NSLocalizedString("Choose one", comment: "")
    }

    static var cancel: String {
        NSLocalizedString("Cancel", comment: "")
    }

    static var widgetFailed: String {
        NSLocalizedString("The sign-in window failed.", comment: "")
    }

    static var widgetComplete: String {
        NSLocalizedString("Finish the sign-in in the window that opens.", comment: "")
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
        String(format: NSLocalizedString("Sign in to %@ again", comment: ""), provider)
    }

    static func signInOn(_ device: String) -> String {
        String(format: NSLocalizedString("Sign in again on %@", comment: ""), device)
    }

    static func expiresSoon(_ provider: String) -> String {
        String(format: NSLocalizedString("Your %@ sign-in expires soon", comment: ""), provider)
    }

    static func expiresOn(_ date: String) -> String {
        String(format: NSLocalizedString("Expires on %@", comment: ""), date)
    }

    static var collectorOffline: String {
        NSLocalizedString("The computer that reads this source is offline, so you cannot sign in again right now.", comment: "")
    }

    static var refreshing: String {
        NSLocalizedString("Refreshing sources…", comment: "")
    }

    static func renewedTitle(_ name: String) -> String {
        String(format: NSLocalizedString("Signed in to %@ again.", comment: ""), name)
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
        NSLocalizedString("Restart Omnesis on that computer.", comment: "")
    }

    static var executableLabel: String {
        NSLocalizedString("File to allow", comment: "")
    }

    static var executableTitle: String {
        NSLocalizedString(
            "Add this file to the list. It is the program that reads the data, not the app that started it.",
            comment: ""
        )
    }

    static var itsCollector: String {
        NSLocalizedString("its computer", comment: "")
    }
}

/// Phone wording.
extension AddSourceCopy {
    static var connectComputer: String {
        NSLocalizedString("Connect a computer", comment: "")
    }

    static var moreSources: String {
        NSLocalizedString("More sources", comment: "")
    }

    static var moveInstead: String {
        NSLocalizedString("Move it to another computer", comment: "")
    }

    static var notBack: String {
        NSLocalizedString("It did not come back?", comment: "")
    }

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

    static func refusedMemberPaused(_ device: String) -> String {
        String(format: NSLocalizedString("Already set up on %@, but paused. Resume it from Sources.", comment: ""), device)
    }

    static func refusedMember(_ device: String) -> String {
        String(format: NSLocalizedString("Already set up on %@.", comment: ""), device)
    }

    static func refusedPaused(_ host: String, _ device: String) -> String {
        String(
            format: NSLocalizedString(
                "Paused on %1$@. Resume it from Sources before adding it to %2$@.",
                comment: ""
            ),
            host,
            device
        )
    }

    static func refusedExclusive(_ host: String) -> String {
        String(format: NSLocalizedString("Read by %@. Only one computer can read it at a time.", comment: ""), host)
    }

    static func nowShared(_ name: String) -> String {
        String(format: NSLocalizedString("Another computer can now read %@.", comment: ""), name)
    }

    static func noHost(_ name: String) -> String {
        String(
            format: NSLocalizedString(
                "No connected computer can read %@ right now. Start Omnesis on the one that does. This page moves on by itself.",
                comment: ""
            ),
            name
        )
    }

    static var gatewayUpdate: String {
        NSLocalizedString("Update Omnesis to do this from the app.", comment: "")
    }

    static var unreachable: String {
        NSLocalizedString("Couldn’t reach Omnesis. Check the connection and try again.", comment: "")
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
        NSLocalizedString("Omnesis can’t be reached right now. This screen keeps trying.", comment: "")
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

    static var shareCode: String {
        NSLocalizedString("Share the code", comment: "")
    }

    static var qrSamePhone: String {
        NSLocalizedString(
            "If the app that scans it is on this phone, share the code to another screen and scan it there.",
            comment: ""
        )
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

    // MARK: - Signing in on this phone

    static var pageOpensHere: String {
        NSLocalizedString("The page opens here and closes by itself once you have signed in.", comment: "")
    }

    static var pageClosed: String {
        NSLocalizedString("The page was closed before the sign-in came back. You can open it again.", comment: "")
    }

    /// Stands over the ways a sign-in can come back, before anything went wrong.
    static var waysToChoose: String {
        NSLocalizedString("Choose how the sign-in comes back.", comment: "")
    }

    /// Stands over the same ways for a sign-in that did not come back.
    static var waysTitle: String {
        NSLocalizedString("Choose another way for the sign-in to come back.", comment: "")
    }

    static var wayCurrent: String {
        NSLocalizedString("Using this one", comment: "")
    }

    static var wayPassedOver: String {
        NSLocalizedString("Skipped last time", comment: "")
    }

    static var wayGateway: String {
        NSLocalizedString("Your gateway", comment: "")
    }

    static var wayPage: String {
        NSLocalizedString("Omnesis sign-in page", comment: "")
    }

    static var wayPhone: String {
        NSLocalizedString("This iPhone", comment: "")
    }

    static var wayTablet: String {
        NSLocalizedString("This iPad", comment: "")
    }

    static var wayOther: String {
        NSLocalizedString("Try another way", comment: "")
    }

    static var wayPaste: String {
        NSLocalizedString("Paste it yourself", comment: "")
    }

    static var wayPasteDetail: String {
        NSLocalizedString("Finish in any browser, then paste the last page’s address.", comment: "")
    }

    static var lastPageBlank: String {
        NSLocalizedString("The last page may not load. Its address is all you need.", comment: "")
    }

    static var openAgain: String {
        NSLocalizedString("Open again", comment: "")
    }

    static var openInBrowser: String {
        NSLocalizedString("Open in your browser", comment: "")
    }

    static var declinedTitle: String {
        NSLocalizedString("Sign-in cancelled", comment: "")
    }

    static var declinedText: String {
        NSLocalizedString("Nothing was connected.", comment: "")
    }

    static var enterAgain: String {
        NSLocalizedString("Enter them again", comment: "")
    }

    static var signInRefused: String {
        NSLocalizedString("The sign-in did not go through, so nothing was connected.", comment: "")
    }

    static var pageDoneTitle: String {
        NSLocalizedString("Back to Omnesis", comment: "")
    }

    static var pageDone: String {
        NSLocalizedString("Omnesis has the sign-in and is finishing it. You can close this page.", comment: "")
    }

    static var pageRefusedTitle: String {
        NSLocalizedString("Not signed in", comment: "")
    }

    static var pageRefused: String {
        NSLocalizedString("Nothing was connected. You can close this page and go back to Omnesis.", comment: "")
    }

    static func signInElsewhere(_ machine: String) -> String {
        String(format: NSLocalizedString("Sign in on %@ instead", comment: ""), machine)
    }
}

// swiftlint:enable line_length
