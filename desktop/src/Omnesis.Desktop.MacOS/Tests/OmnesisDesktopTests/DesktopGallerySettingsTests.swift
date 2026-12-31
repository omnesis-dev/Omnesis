// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window with Settings in front: General, stopping and resetting this Mac, Privacy and Performance.
@MainActor
final class DesktopGallerySettingsTests: XCTestCase {
    static let confirmation = String(repeating: "c", count: 64)
    private static let starting = #"{"phase":"waiting","mode":"home"}"#

    private func photograph(
        _ name: String, open: @MainActor () async throws -> DesktopGallery.Scene,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopGallery.photograph("gallery-settings-" + name, open: open, prepare: prepare)
    }

    // MARK: General

    func testGeneralOnTheLibrarysComputer() async throws {
        try await photograph("general") { try await DesktopGalleryLibrary().settings() } prepare: { page in
            try await page.shows("Your library is connected")
            try await page.shows("Access away from home")
        }
        let relay = #"{"enabled":true,"config":{"relayUrl":"https://relay.example.com"},"account":{"linked":true},"tunnel":{"state":"online"}}"#
        try await photograph("general-account") {
            try await DesktopGalleryLibrary(["GET /admin/cloud-relay": .json(relay)]).settings()
        } prepare: { try await $0.shows(id: "settings-manage-account") }
        try await photograph("general-no-account") {
            try await DesktopGalleryLibrary([
                "GET /admin/cloud-relay": .json(#"{"enabled":true,"account":{"linked":false}}"#),
            ]).settings()
        } prepare: { try await $0.shows("Your Omnesis account isn’t connected.") }
    }

    func testGeneralWhileTheLibraryDoesNotAnswer() async throws {
        try await photograph("general-unanswered") {
            let library = try await DesktopGalleryLibrary(mode: "joined", collecting: true)
            library.kept(on: "Studio")
            library.answer("GET /admin/sources", .unreachable)
            await library.store.refreshPrerequisiteMetadata()
            await library.store.refreshPrerequisiteMetadata()
            return library.settings()
        } prepare: { page in
            try await page.shows("Omnesis couldn’t check your library")
            try await page.shows("Kept on Studio and encrypted. Omnesis keeps trying.")
        }
    }

    func testGeneralOnAJoinedComputer() async throws {
        for collecting in [true, false] {
            try await photograph(collecting ? "general-joined" : "general-uses-only") {
                let library = try await DesktopGalleryLibrary(mode: "joined", collecting: collecting)
                library.kept(on: "Studio")
                return library.settings()
            } prepare: { page in
                try await page.shows("Kept on Studio and encrypted.")
                try await page.shows("Remote library · Studio")
            }
        }
    }

    func testGeneralWhileTheLibraryStarts() async throws {
        try await photograph("closed") { try DesktopGalleryBackground.scene(Self.starting, setUp: true) } prepare: { page in
            page.store.presentSettings = true
            try await page.shows(id: "settings-library-status")
            try await page.shows("Starting your library")
        }
    }

    func testGeneralAsksForPower() async throws {
        for (name, power, text) in [
            ("battery", DesktopMacServerPowerObservation(status: .onBattery, laptop: true), "On battery"),
            ("laptop", .init(status: .sleepEnabled, laptop: true), "Can sleep"),
            ("sleeps", .init(status: .sleepEnabled, restart: .automatic), "Sleeps"),
        ] {
            try await photograph("general-" + name) { try await DesktopGalleryLibrary(power: power).settings() } prepare: { page in
                try await page.shows(text)
            }
        }
    }

    func testGeneralWithAFullDisk() async throws {
        try await photograph("general-full") { try await DesktopGalleryLibrary(storage: "blocked").settings() } prepare: { page in
            try await page.shows("Collection is paused. Free up space or change your limits.")
        }
    }

    /// Not having asked yet is not a fault: only a connection that is known to be down is called offline.
    func testGeneralWhenTheConnectionIsNotKnown() async throws {
        for (name, answer, text) in [
            ("unknown", DesktopGalleryAccess.ready, "Omnesis couldn’t check the connection yet."),
            ("offline", DesktopGalleryAccess.unreachable, "Other devices can’t reach your library right now."),
        ] {
            try await photograph("general-connection-" + name) {
                try await DesktopGalleryLibrary(["GET /admin/cloud-relay": answer], route: "unavailable").settings()
            } prepare: { page in
                try await page.shows(text)
            }
        }
    }

    func testTheWebPortalDidNotOpen() async throws {
        try await photograph("portal-failed") {
            let service = try await DesktopGalleryService(["openPortal": .fails("The web portal didn’t open. Try again.")])
            return try await DesktopGalleryLibrary.scene(service)
        } prepare: { page in
            try await page.press("settings-open-portal")
            try await page.shows("The web portal didn’t open. Try again.")
        }
    }

    // MARK: Stopping and resetting

    func testStopQuestion() async throws {
        try await photograph("stop") { try await DesktopGalleryLibrary().settings() } prepare: { page in
            try await page.press("settings-stop")
            try await page.shows("Your phone, the browser extension and your assistants can’t reach your library")
        }
    }

    private static let plan = #"""
    {"available":true,"mode":"erase-data","confirmationId":"\#(
        confirmation
    )","summary":"Erase this library.","dataKept":false,"keyKept":false}
    """#

    func testResetQuestions() async throws {
        for (mode, text) in [
            ("home", "This permanently deletes this Mac’s library"), ("joined", "This permanently erases local Omnesis data"),
        ] {
            try await photograph("reset-" + mode) {
                let service = try await DesktopGalleryService(["removePreview": .result(Self.plan)])
                let library = try await DesktopGalleryLibrary(mode: mode, collecting: mode == "joined" ? true : nil, bridge: service.bridge)
                if mode == "joined" { library.kept(on: "Studio") }
                return library.settings(service: service)
            } prepare: { page in
                try await page.press("settings-reset")
                try await page.shows(text)
            }
        }
    }

    func testResetThatFails() async throws {
        try await photograph("reset-not-prepared") {
            try await DesktopGalleryLibrary.scene(DesktopGalleryService(["removePreview": .fails("The removal could not be reviewed.")]))
        } prepare: { page in
            try await page.press("settings-reset")
            try await page.reveal(text: "Omnesis couldn’t prepare the reset. Reopen the app and try again.")
            try await page.hides("The removal could not be reviewed.")
        }
        try await photograph("reset-unfinished") {
            try await DesktopGalleryLibrary.scene(DesktopGalleryService([
                "removePreview": .result(Self.plan), "remove": .fails("The reset didn’t finish. Try again."),
            ]))
        } prepare: { page in
            try await page.press("settings-reset")
            try await page.press(titled: "Erase Library and Reset")
            try await page.shows("The reset didn’t finish. Try again.")
        }
    }

    func testSettingUpAgainAfterAReset() async throws {
        let erased = #"{"phase":"waiting","retired":true,"retirement":{"mode":"erase-data","phase":"complete"}}"#
        for fails in [false, true] {
            try await photograph(fails ? "reset-restart-failed" : "reset-done") {
                let service = try await DesktopGalleryService(["freshInstallPreview": .fails("Setup could not be started again.")])
                return try DesktopGalleryBackground.scene(service, erased)
            } prepare: { page in
                try await page.shows(id: "reset-setup")
                guard fails else { return }
                try await page.press("reset-setup")
                try await page.shows("Omnesis couldn’t restart setup.")
            }
        }
    }

    // MARK: Privacy

    /// The library's tasks done by a service on the internet, Acme AI.
    static func outside(allowed: Bool) -> PortalFixture.Reply {
        let display = #"{"providerId":"acme","providerLabel":"Acme AI","modelName":"acme-large","available":true,"configured":true}"#
        let assignment = #"{"kind":"http","backendKey":"acme","model":"acme-large","onHost":false"#
        return .json(#"""
        {"assignmentDisplays":{"agent":\#(display),"transcriber":\#(display),"embedder":\#(display)},
         "capabilities":[
           {"role":"agent","title":"Agent","description":"Answers questions.","icon":"chat"},
           {"role":"transcriber","title":"Transcriber","description":"Transcribes voice.","icon":"mic"},
           {"role":"embedder","title":"Embedder","description":"Finds related information.","icon":"search"}],
         "inference":{"allowRemoteInference":\#(allowed),
           "backends":{"acme":{"type":"http","status":"ready","url":"https://ai.example.com/v1","models":["acme-large"]}},
           "assignments":{"agent":\#(assignment)},"transcriber":\#(assignment)},"embedder":\#(assignment),"available":false}}},
         "catalog":[],"installed":[]}
        """#)
    }

    func testPrivacy() async throws {
        try await photograph("privacy") {
            try await DesktopGalleryLibrary(["GET /admin/models": Self.outside(allowed: true)]).settings(.privacy)
        } prepare: { try await $0.shows("May send information to Acme AI") }
        for asks in [false, true] {
            try await photograph(asks ? "privacy-allow" : "privacy-off") {
                try await DesktopGalleryLibrary(["GET /admin/models": Self.outside(allowed: false)]).settings(.privacy)
            } prepare: { page in
                try await page.shows("Nothing is sent to an AI service.")
                guard asks else { return }
                try await page.press("privacy-remote")
                try await page.shows("Send information to AI services?")
                try await page.shows("Acme AI will receive what its work needs from your library.")
            }
        }
    }

    func testTurningOutsideServicesOffAndOnIsSaved() async throws {
        var library: DesktopGalleryLibrary?
        try await photograph("privacy-not-saved") {
            let open = try await DesktopGalleryLibrary([
                "GET /admin/models": Self.outside(allowed: true), "PATCH /admin/config": .json("{}"),
            ])
            library = open
            return open.settings(.privacy)
        } prepare: { page in
            let library = try XCTUnwrap(library)
            try await page.shows("The services you chose receive what their work needs.")
            library.answer("GET /admin/models", Self.outside(allowed: false))
            try await page.press("privacy-remote")
            try await page.shows("Nothing is sent to an AI service.")
            XCTAssertEqual(try Self.choices(library), [false])
            // Allowing it again needs the owner's agreement, and is refused aloud when it can't be saved.
            library.answer("PATCH /admin/config", .status(500))
            try await page.press("privacy-remote")
            try await page.shows("Send information to AI services?")
            XCTAssertEqual(try Self.choices(library), [false])
            try await page.press(titled: "Allow")
            try await page.waits(for: "the choice to be sent") { try Self.choices(library) == [false, true] }
            try await page.shows("Omnesis couldn’t save this choice. Try again.")
            try await page.shows("Nothing is sent to an AI service.")
        }
    }

    private static func choices(_ library: DesktopGalleryLibrary) throws -> [Bool] {
        try library.fixture.requests.filter { $0.httpMethod == "PATCH" && $0.url?.path == "/admin/config" }.map {
            try XCTUnwrap(
                JSONDecoder()
                    .decode([String: [String: Bool]].self, from: XCTUnwrap(PortalFixture.body($0)))["inference"]?["allowRemoteInference"]
            )
        }
    }

    func testInstallationReports() async throws {
        for (name, acknowledged, id) in [("reports", true, "reports-toggle"), ("reports-unanswered", false, "reports-allow")] {
            try await photograph(name) {
                try await DesktopGalleryLibrary([
                    "GET /admin/telemetry": .json(
                        #"{"enabled":\#(!acknowledged),"acknowledged":\#(acknowledged),"forcedDisabled":false,"runtimeAllowed":true}"#
                    ),
                    "GET /admin/models": Self.outside(allowed: false),
                ]).settings(.privacy)
            } prepare: { page in
                try await page.shows(id: id)
                try await page.shows(id: "privacy-remote")
            }
        }
    }

    // MARK: Performance

    private static func memory(library: Int, charts: Int? = nil) -> DesktopGalleryLibrary.Answers {
        let config = #"{"config":{"gateway":{"memoryLimitMb":\#(library)\#(charts.map { #","analyticsMemoryLimitMb":\#($0)"# } ?? "")}}}"#
        return [
            "GET /admin/config": .json(config), "PATCH /admin/config": .json(config),
            "GET /admin/process-vitals": .json(#"{"memory":{"current":{"rssBytes":2147483648}}}"#),
        ]
    }

    func testPerformance() async throws {
        try await photograph("memory") { try await DesktopGalleryLibrary(Self.memory(library: 4096)).settings(.memory) } prepare: { page in
            try await page.shows("Your library is using 2 GiB")
            try await page.shows("4096", in: "memory-library-size")
        }
        try await photograph("memory-invalid") {
            try await DesktopGalleryLibrary(Self.memory(library: 4096)).settings(.memory)
        } prepare: { page in
            try await page.shows("Your library is using 2 GiB")
            try await page.type("100", into: "memory-library-size")
            try await page.shows("Enter at least 256 MiB, or choose Automatic.")
        }
    }

    func testNewMemoryNeedsARestart() async throws {
        for asks in [false, true] {
            try await photograph(asks ? "memory-restart-question" : "memory-restart") {
                try await DesktopGalleryLibrary(Self.memory(library: 4096)).settings(.memory)
            } prepare: { page in
                try await page.shows("Your library is using 2 GiB")
                try await page.type("1024", into: "memory-library-size")
                try await page.press("memory-save")
                try await page.shows("Restart to use the new limits")
                guard asks else { return }
                try await page.press("memory-restart")
                try await page.shows("Search, answers and collection pause for a moment.")
            }
        }
    }

    func testMemoryOfALibraryOnAnotherComputer() async throws {
        try await photograph("memory-joined") {
            let library = try await DesktopGalleryLibrary(Self.memory(library: 4096, charts: 512), mode: "joined")
            library.kept(on: "Studio")
            return library.settings(.memory)
        } prepare: { page in
            try await page.shows("Measured on Studio.")
            try await page.type("2048", into: "memory-library-size")
            try await page.press("memory-save")
            try await page.shows("Restart Omnesis on Studio")
        }
    }
}
