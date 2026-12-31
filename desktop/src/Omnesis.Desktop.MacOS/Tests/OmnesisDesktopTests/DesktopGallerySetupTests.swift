// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while Omnesis is being set up: choosing a library and connecting an account.
@MainActor
final class DesktopGallerySetupTests: XCTestCase {
    private static let terms = #""acmeTermsUrl":"https://ca.example.com/terms""#

    private static func account(_ policy: String, terms: Bool = true) -> String {
        #"{"phase":"accountRequired","mode":"home","encrypted":true,"signup":{"policy":"\#(policy)"\#(terms ? "," + Self.terms : "")}}"#
    }

    private func photograph(_ name: String, _ state: String, says text: String) async throws {
        try await DesktopGallery.photograph("gallery-setup-" + name) { try DesktopGalleryBackground.scene(state) } prepare: { page in
            try await page.shows(text)
        }
    }

    // MARK: Choosing

    func testWelcome() async throws {
        try await photograph("welcome", #"{"phase":"welcome"}"#, says: "Create My First Library")
        try await photograph(
            "welcome-command-line", #"{"phase":"welcome","commandLineSetup":true}"#, says: "This Mac has files from a command-line setup."
        )
    }

    func testAFailedStartIsSaidAboveTheWelcome() async throws {
        try await DesktopGallery.photograph("gallery-setup-welcome-failure") {
            let background = try DesktopGalleryBackground(#"{"phase":"welcome"}"#)
            background.store.failure =
                "This copy of Omnesis is missing its background service. Install the complete Omnesis app to continue."
            return background.scene
        } prepare: { page in
            try await page.shows(id: "runtime-error")
        }
    }

    func testWhereTheLibraryLives() async throws {
        try await DesktopGallery.photograph("gallery-setup-home") {
            try DesktopGalleryBackground.scene(#"{"phase":"welcome"}"#)
        } prepare: { page in
            try await page.press("create-library")
            try await page.shows("Where should your library live?")
            try await page.shows(id: "library-location")
        }
        try await DesktopGallery.photograph("gallery-setup-home-separate") {
            try DesktopGalleryBackground.scene(#"{"phase":"welcome","commandLineSetup":true}"#)
        } prepare: { page in
            try await page.press("create-library")
            try await page.shows("Create a separate library?")
        }
        try await photograph(
            "home-not-found", #"{"phase":"chooseHome","message":"Set up Omnesis on the computer that will keep it."}"#,
            says: "Omnesis didn’t find a library on your account"
        )
    }

    func testAnotherFolder() async throws {
        let folder = URL(fileURLWithPath: "/Users/Shared/Maya’s libraries", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try await DesktopGallery.photograph("gallery-setup-home-folder") {
            let background = try DesktopGalleryBackground(#"{"phase":"welcome"}"#)
            background.store.chooseLibraryParent = { _ in folder }
            return background.scene
        } prepare: { page in
            try await page.press("create-library")
            try await page.press("library-choose-folder")
            try await page.shows(id: "library-default")
        }
        try await DesktopGallery.photograph("gallery-setup-home-folder-refused") {
            let background = try DesktopGalleryBackground(#"{"phase":"welcome"}"#)
            background.store.chooseLibraryParent = { _ in URL(fileURLWithPath: "/System", isDirectory: true) }
            return background.scene
        } prepare: { page in
            try await page.press("create-library")
            try await page.press("library-choose-folder")
            try await page.shows("Choose another folder")
        }
    }

    // MARK: The account

    func testCreatingAnAccount() async throws {
        try await photograph("account-open", Self.account("open"), says: "Create your Omnesis account")
        try await photograph("account-invitation", Self.account("invite"), says: "Invitation")
        try await photograph("account-closed", Self.account("closed"), says: "Omnesis accounts are closed for now.")
        try await photograph("account-offline", Self.account("invite", terms: false), says: "Can’t reach the internet")
    }

    func testAnInvitationAndTheTermsFilledIn() async throws {
        try await DesktopGallery.photograph("gallery-setup-account-filled") {
            try DesktopGalleryBackground.scene(Self.account("invite"))
        } prepare: { page in
            try await page.type("https://relay.example.com/invite/ABCD-EFGH", into: "invitation-code")
            try await page.press("account-terms")
            try await page.waits(for: "the button that creates the account") { try page.enabled("connect-account") }
        }
    }

    private func connecting(_ name: String, _ steps: [String], says text: String) async throws {
        try await DesktopGallery.photograph("gallery-setup-" + name) {
            let background = try DesktopGalleryBackground(Self.account("open"))
            for step in steps {
                try background.asks(#"{"id":"connect-1","kind":"accountConnect","intent":"create",\#(step)}"#)
            }
            return background.scene
        } prepare: { page in
            try await page.shows(text)
        }
    }

    private static let signIn =
        #""stage":"signIn","url":"https://relay.example.com/sign-in","code":"ABCD-EFGH","connectUrl":"https://relay.example.com/c""#

    func testConnectingTheAccount() async throws {
        let verify = #""stage":"verify","url":"https://dns.example.com/check""#
        try await connecting("account-sign-in", [verify, Self.signIn], says: "ABCD-EFGH")
        try await connecting(
            "account-address", [verify, Self.signIn, #""stage":"secureAddress","step":"certificate""#], says: "a few minutes"
        )
        try await connecting(
            "account-page-refused", [#""stage":"signIn","url":"http://relay.example.com/sign-in""#], says: "invalid sign-in"
        )
    }

    func testTheConnectedAccountWhileTheLibraryIsPrepared() async throws {
        try await DesktopGallery.photograph("gallery-setup-account-connected") {
            let background = try DesktopGalleryBackground(Self.account("open"))
            try background.asks(#"{"id":"connect-1","kind":"accountConnect","intent":"existing",\#(Self.signIn)}"#)
            try background.asks(#"{"id":"connect-1","kind":"accountConnect","intent":"existing","stage":"done","existingAccount":true}"#)
            try background.asks(#"{"id":"connect-1","kind":"ended"}"#)
            try background.says(#"{"phase":"preparing","mode":"home","encrypted":true}"#)
            return background.scene
        } prepare: { page in
            try await page.shows(id: "account-connected")
            try await page.shows("Preparing your library")
        }
    }

    func testALibraryWithoutAnAccountCanBeKeptOrErased() async throws {
        try await DesktopGallery.photograph("gallery-setup-account-remove") {
            try DesktopGalleryBackground.scene(Self.account("open"))
        } prepare: { page in
            try await page.press("setup-settings")
            try await page.press("settings-remove")
            try await page.shows("Remove Omnesis")
        }
    }

    // MARK: Joining a library

    func testHowOmnesisIsUsedHere() async throws {
        try await DesktopGallery.photograph("gallery-setup-join") {
            try DesktopGalleryBackground.scene(#"{"phase":"welcome"}"#)
        } prepare: { page in
            try await page.press("find-library")
            try await page.shows("How will you use Omnesis on this Mac?")
            try await page.shows(id: "join-sign-in")
        }
    }

    func testSigningInToFindTheLibrary() async throws {
        func page(_ name: String, _ asked: [String], says text: String) async throws {
            try await DesktopGallery.photograph("gallery-setup-" + name) {
                let background = try DesktopGalleryBackground(#"{"phase":"welcome"}"#)
                for interaction in asked {
                    try background.asks(interaction)
                }
                return background.scene
            } prepare: { try await $0.shows(text) }
        }
        let find = #""kind":"accountConnect","intent":"find""#
        let access = #"{"id":"a",\#(find),"role":"interactive",\#(Self.signIn)}"#
        let collection = #"{"id":"b",\#(find),"role":"collector",\#(Self.signIn)}"#
        try await page("join-signing-in", [#"{"id":"a",\#(find),"stage":"starting"}"#], says: "Sign in to find your library")
        try await page("join-approve-access", [access], says: "Approve access to your library")
        try await page(
            "join-approve-collection", [access, #"{"id":"a","kind":"ended"}"#, collection], says: "Approve collection from this Mac"
        )
    }

    func testTheLibrariesThatWereFound() async throws {
        func question(_ name: String, _ json: String, _ text: String) async throws {
            try await DesktopGallery.photograph("gallery-setup-" + name) {
                let background = try DesktopGalleryBackground(#"{"phase":"welcome"}"#)
                try background.asks(json)
                return background.scene
            } prepare: { page in
                try await page.shows(text)
            }
        }
        try await question("join-found", #"""
        {"id":"q","kind":"chooseGateway","canCreateSeparate":true,"choices":[{"id":"studio","name":"Studio Mac","online":true}]}
        """#, "We found your library")
        try await question("join-choose", #"""
        {"id":"q","kind":"chooseGateway","message":"Choose the library you set up on your other computer.",
         "choices":[{"id":"studio","name":"Studio Mac","online":true},{"id":"attic","name":"Attic Mac","online":true}]}
        """#, "Choose your library")
        try await question("join-offline", #"""
        {"id":"q","kind":"chooseGateway","choices":[{"id":"studio","name":"Studio Mac","online":false}]}
        """#, "wake the computer that keeps it")
        try await question("join-compare", #"""
        {"id":"q","kind":"compareCode","code":"314159","message":"Check this code on Maya’s iPhone."}
        """#, "Check that the codes match")
    }

    func testASignInLeftUnfinished() async throws {
        try await photograph(
            "join-resume", #"{"phase":"waiting","mode":"joined","pendingSignIn":"collector"}"#,
            says: "You’ve approved access to your library."
        )
        try await photograph(
            "join-ended",
            #"{"phase":"error","mode":"joined","message":"Your account could not connect. Check your internet connection and try again."}"#,
            says: "Your account could not connect."
        )
    }
}

/// Pictures of the whole window while Omnesis prepares, starts, stops or can't go on.
@MainActor
final class DesktopGalleryStartingTests: XCTestCase {
    private func photograph(
        _ name: String, _ state: String, says text: String, setUp: Bool = false, helpDelay: Duration = .seconds(30)
    ) async throws {
        try await DesktopGallery.photograph("gallery-setup-" + name, helpDelay: helpDelay) {
            try DesktopGalleryBackground.scene(state, setUp: setUp)
        } prepare: { page in
            try await page.shows(text)
        }
    }

    // MARK: Starting

    func testStarting() async throws {
        for (name, delay) in [("starting", Duration.seconds(30)), ("starting-slow", .zero)] {
            try await DesktopGallery.photograph("gallery-setup-" + name, helpDelay: delay) {
                let bridge = RuntimeBridge(preparation: { _ in
                    try await Task.sleep(for: .seconds(60))
                    throw CancellationError()
                })
                let background = try DesktopGalleryBackground(setUp: true, bridge: bridge)
                background.store.start()
                return DesktopGallery.Scene(store: background.store) { await background.store.cancelStartup() }
            } prepare: { page in
                try await page.shows("Omnesis is starting…")
                if delay == .zero { try await page.shows(id: "starting-cancel") }
            }
        }
        try await photograph(
            "checking",
            #"{"phase":"ready","mode":"home","encrypted":false}"#,
            says: "Checking that your library is protected",
            setUp: true
        )
    }

    func testStartingTheLibrary() async throws {
        let waiting = #"{"phase":"waiting","mode":"home"}"#
        try await photograph("waiting-home", waiting, says: "Starting your library on this Mac")
        try await photograph("waiting-home-slow", waiting, says: "Your library is taking longer to start", helpDelay: .zero)
        try await photograph(
            "waiting-home-slow-returning",
            waiting,
            says: "Your library is taking longer to start",
            setUp: true,
            helpDelay: .zero
        )
    }

    func testLookingForTheLibrary() async throws {
        try await photograph("waiting-library", #"{"phase":"waiting"}"#, says: "Looking for your library")
        try await photograph("waiting-joined", #"{"phase":"waiting","mode":"joined","homeName":"Studio"}"#, says: "Waiting for Studio", setUp: true)
    }

    // MARK: Preparing

    private func settingUp(_ name: String, step: String, says text: String, helpDelay: Duration = .seconds(30)) async throws {
        try await DesktopGallery.photograph("gallery-setup-" + name, helpDelay: helpDelay) {
            let background = try DesktopGalleryBackground(#"{"phase":"chooseHome"}"#)
            let steps = ["install", "background", "start", "search"]
            for reached in try steps.prefix(through: XCTUnwrap(steps.firstIndex(of: step))) {
                try background.asks(#"""
                {"id":"setup-1","kind":"setupProgress","mode":"home","steps":["install","background","start","search"],"step":"\#(reached)"}
                """#)
            }
            return background.scene
        } prepare: { page in
            try await page.shows(text)
        }
    }

    func testSettingUpStepByStep() async throws {
        try await settingUp("steps-background", step: "background", says: "checks Omnesis’s files")
        try await settingUp("steps-start-slow", step: "start", says: "can take a few minutes", helpDelay: .zero)
    }

    func testPreparingSearch() async throws {
        try await photograph("preparing", #"{"phase":"preparing","mode":"home"}"#, says: "Getting ready…")
        try await photograph("preparing-download", #"""
        {"phase":"preparing","mode":"home","searchModel":{"state":"downloading","downloadedBytes":150000000,"totalBytes":600000000}}
        """#, says: "150 MB of 600 MB")
        try await photograph(
            "search-missing", #"{"phase":"error","mode":"home","searchModel":{"state":"needs-download"}}"#,
            says: "Search isn’t installed yet"
        )
    }

    // MARK: Stopped, or stuck

    func testStopped() async throws {
        try await photograph("stopped-home", #"{"phase":"waiting","mode":"home","stopped":true}"#, says: "Omnesis is stopped on this Mac")
        try await photograph(
            "stopped-joined",
            #"{"phase":"waiting","mode":"joined","stopped":true}"#,
            says: "Nothing is collected on this Mac"
        )
        try await photograph(
            "removed", #"{"phase":"waiting","mode":"home","retired":true,"retirement":{"mode":"keep-data","phase":"complete"}}"#,
            says: "Omnesis is stopped on this Mac"
        )
    }

    func testAStepThatFailed() async throws {
        let failed = #"{"phase":"error","mode":"home","message":"Omnesis could not open your library."}"#
        try await photograph("failed", failed, says: "Omnesis could not open your library.")
        for (name, mode) in [("settings-home", "home"), ("settings-joined", "joined")] {
            try await DesktopGallery.photograph("gallery-setup-" + name) {
                try DesktopGalleryBackground.scene(#"{"phase":"error","mode":"\#(mode)","message":"Omnesis could not open your library."}"#)
            } prepare: { page in
                try await page.press("setup-settings")
                try await page.shows(id: "settings-remove")
            }
        }
    }

    func testACopyWithoutASignature() async throws {
        try await DesktopGallery.photograph("gallery-setup-unsigned") {
            let background = try DesktopGalleryBackground(#"{"phase":"welcome"}"#)
            background.store.backgroundStartupBlock = .signedBuildRequired
            background.store.failure = DesktopBackgroundObserver.StartupBlock.signedBuildRequired.localizedDescription
            return background.scene
        } prepare: { page in
            try await page.shows("Install a signed copy of Omnesis")
        }
    }
}
