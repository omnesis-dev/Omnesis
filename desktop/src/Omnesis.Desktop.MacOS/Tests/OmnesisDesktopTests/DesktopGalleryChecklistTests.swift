// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window on the Setup page: whether this Mac is ready, and the optional steps.
@MainActor
final class DesktopGalleryChecklistTests: XCTestCase {
    private typealias Library = DesktopGalleryLibrary

    private func photograph(
        _ name: String,
        _ open: @MainActor () async throws -> DesktopGalleryLibrary,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph(
            "gallery-checklist-" + name, open: { try await open().at(.setup) }, prepare: { page in
                try await page.hides("Checking sleep settings…")
                try await prepare(page)
            }
        )
    }

    private static let asleep = DesktopMacServerPowerObservation(status: .sleepEnabled, restart: .automatic)

    // MARK: This Mac

    func testAllSet() async throws {
        try await photograph("ready") { try await Library() } prepare: { page in
            try await page.shows("You’re all set")
            try await page.shows("Sources connected")
        }
    }

    func testStillChecking() async throws {
        try await photograph("checking") { try await Library(route: "checking") } prepare: { page in
            try await page.shows("Checking this Mac…")
            try await page.shows("Checking remote access…")
        }
    }

    func testSomethingNeedsThePerson() async throws {
        try await photograph("one-thing") { try await Library(power: Self.asleep) } prepare: { page in
            try await page.shows("Keep this Mac awake")
            try await page.shows(id: "mac-server-steps")
        }
        try await photograph("several-things") {
            try await Library(
                ["GET /admin/sync/status": .json(Library.health(["mail:maya": "needs-auth"]))],
                power: Self.asleep, storage: "blocked", route: "unavailable"
            )
        } prepare: { page in
            try await page.shows("Collection is paused to protect storage")
            try await page.shows("Check remote access")
            try await page.shows("A source needs you")
        }
        try await photograph("remote-access") { try await Library(route: "unavailable") } prepare: { page in
            try await page.shows(id: "setup-review-connection")
        }
        try await photograph("free-space") { try await Library(storage: "unavailable") } prepare: { page in
            try await page.shows(id: "setup-review-storage")
        }
    }

    func testTheFirstRepairStandsAboveAnotherPage() async throws {
        try await DesktopGallery.photograph("gallery-checklist-strip") {
            try await Library(power: Self.asleep).at(.ask)
        } prepare: { page in
            try await page.shows("Keep this Mac awake")
            try await page.shows("Don’t Remind Me")
        }
    }

    func testKeepingThisMacAwake() async throws {
        try await photograph("awake-desktop") { try await Library(power: Self.asleep) } prepare: { page in
            try await page.press("mac-server-steps")
            try await page.shows("Open System Settings")
        }
        let laptop = DesktopMacServerPowerObservation(status: .sleepEnabled, laptop: true)
        try await photograph("laptop") { try await Library(power: laptop) } prepare: { page in
            try await page.shows("Your library pauses while this Mac sleeps")
        }
        try await photograph("awake-laptop") { try await Library(power: laptop) } prepare: { page in
            try await page.press("mac-server-steps")
            try await page.shows("Open System Settings")
        }
    }

    func testTheLibraryDoesNotAnswerAboutItsSources() async throws {
        try await photograph("sources-unanswered") {
            let library = try await Library()
            library.answer("GET /admin/sources", .status(503, #"{"error":"unavailable"}"#))
            await library.store.refreshPrerequisiteMetadata()
            await library.store.refreshPrerequisiteMetadata()
            return library
        } prepare: { page in
            try await page.shows(id: "setup-source-connection")
        }
    }

    func testAMacThatJoined() async throws {
        let refused = #"{"items":[{"id":"local","name":"Maya’s MacBook Pro","kind":"collector","online":false,"needsPairing":true}]}"#
        // The sources of the library are another computer's.
        let sources = Library.sources.replacingOccurrences(of: #""local""#, with: #""studio""#)
        try await photograph("reconnect") {
            try await Library([
                "GET /admin/devices": .json(refused), "GET /admin/sources": .json(#"{"items":\#(sources),"pendingRemovals":[]}"#),
            ], mode: "joined", collecting: true)
        } prepare: { page in
            try await page.shows(id: "setup-reconnect-collector")
        }
        try await photograph("out-of-reach") {
            let library = try await Library(mode: "joined", collecting: true)
            library.kept(on: "Studio")
            library.answer("GET /admin/sources", .unreachable)
            await library.store.refreshPrerequisiteMetadata()
            await library.store.refreshPrerequisiteMetadata()
            return library
        } prepare: { page in
            try await page.shows("Your library can’t be reached")
            try await page.shows("Can’t reach Studio")
            try await page.shows(id: "setup-out-of-reach")
            try await page.hides("Library connected and protected")
            try await page.hides("Optional steps")
        }
        try await photograph("library-only") { try await Library(mode: "joined", collecting: false) } prepare: { page in
            try await page.shows("This Mac doesn’t collect")
        }
    }

    // MARK: What only macOS asks

    func testOpeningAtSignInNeedsApproval() async throws {
        try await photograph("login-items") { try await Library(startup: .approvalRequired) } prepare: { page in
            try await page.shows("Allow Omnesis in Login Items")
        }
    }

    func testInstallingTheAppAgain() async throws {
        try await photograph("install-again") {
            let bridge = RuntimeBridge()
            let library = try await Library(bridge: bridge)
            let epoch = String(repeating: "a", count: 64)
            bridge.onApplicationOwnership?(.init(
                state: .verified, codeEpoch: epoch, originEpoch: epoch, presentation: .retained,
                installation: .recoveredVersionInstallNeeded, installationId: "desktop-0000000000000001"
            ))
            return library
        } prepare: { page in
            try await page.shows(id: "application-installation-recovery")
        }
    }
}

/// The part of the Setup page below this Mac: a question, and the optional steps.
@MainActor
final class DesktopGalleryChecklistStepsTests: XCTestCase {
    private typealias Library = DesktopGalleryLibrary

    private func photograph(
        _ name: String, _ extra: DesktopGalleryLibrary.Answers, prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-checklist-" + name) {
            try await Library(extra).at(.setup)
        } prepare: { page in
            try await page.shows("You’re all set")
            try await page.hides("Checking sleep settings…")
            try await prepare(page)
        }
    }

    private static func devices(_ phone: String) -> PortalFixture.Reply {
        .json(#"{"items":[{"id":"local","name":"Maya’s MacBook Pro","kind":"collector","online":true},\#(phone)]}"#)
    }

    private static let connected = devices(#"{"id":"phone","name":"Maya’s iPhone","kind":"ios","online":true}"#)

    func testAPhone() async throws {
        let unavailable =
            #"{"providerId":"home","providerLabel":"Home server","modelName":"fictional-chat","available":false,"configured":true}"#
        try await photograph("phone-reconnect", [
            "GET /admin/devices": Self.devices(
                #"{"id":"phone","name":"Maya’s iPhone","kind":"ios","online":false,"needsPairing":true}"#
            ),
            "GET /agent/model": .json(unavailable),
            "GET /admin/models": .json(Library.models.replacingOccurrences(of: #""available":true"#, with: #""available":false"#)),
        ]) { page in
            try await page.shows("Your phone needs to reconnect")
            try await page.shows("Your model needs you", in: "setup-models")
            try await page.reveal("setup-iphone")
        }
        try await photograph("phone-offline", [
            "GET /admin/devices": Self.devices(#"{"id":"phone","name":"Maya’s iPhone","kind":"ios","online":false}"#),
        ]) { page in
            try await page.shows("Paired, currently offline")
            try await page.reveal("setup-iphone")
        }
        try await photograph("phone-connected", ["GET /admin/devices": Self.connected]) { page in
            try await page.shows("4 sources in your library")
            try await page.reveal("setup-iphone")
        }
    }

    func testEveryOptionalStepDone() async throws {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let access = """
        {"principals":[{"id":"principal-0001","name":"Claude","kind":"interactive","revokedAt":null,"grants":[
          {"id":"grant-0001","revokedAt":null,"expiresAt":null,"credentials":[
            {"id":"credential-0001","kind":"interactive","oauthClientId":"client-0001","status":"active","revokedAt":null,
             "expiresAt":null,"lastUsedAt":\(now - 60000)}]}]}]}
        """
        try await photograph("steps-done", ["GET /admin/devices": Self.connected, "GET /admin/access": .json(access)]) { page in
            try await page.shows("Connected", in: "setup-link")
            try await page.reveal("setup-link")
        }
    }

    func testWhetherAnAddressIsTheOwners() async throws {
        try await photograph("owner", [
            "GET /people/stats": .json(
                #"{"totalPeople":214,"totalAliases":391,"totalLinks":8120,"selfDetected":false,"pendingMergeCandidates":0,"mergeRules":0}"#
            ),
            "GET /admin/self/candidate": .json(#"{"candidate":{"email":"maya.reeves@example.com"}}"#),
        ]) { page in
            try await page.reveal(text: "maya.reeves@example.com")
        }
    }

    func testInstallationReports() async throws {
        try await photograph("reports", [
            "GET /admin/telemetry": .json(#"{"enabled":true,"acknowledged":false,"forcedDisabled":false,"runtimeAllowed":true}"#),
        ]) { page in
            try await page.reveal("reports-allow")
        }
    }

    func testAnswersWithChatGPT() async throws {
        try await photograph("chatgpt", [
            "GET /agent/model": .json(#"{"providerId":"","providerLabel":"","modelName":"","available":false,"configured":false}"#),
            "GET /admin/models": .json("""
            {"assignmentDisplays":{},
             "capabilities":[{"role":"agent","title":"Agent","description":"Answers questions.","icon":"chat"}],
             "inference":{"backends":{},"assignments":{},
              "codex":{"type":"codex","configured":false,"status":"ok","loggedIn":false,
               "runtime":{"source":"bundled","command":"codex","supported":true},
               "models":["fictional-chat-5"],"modelRoles":{"fictional-chat-5":["agent"]}}},
             "catalog":[],"installed":[]}
            """),
        ]) { page in
            try await page.shows(id: "ai-hero-sign-in")
        }
    }
}
