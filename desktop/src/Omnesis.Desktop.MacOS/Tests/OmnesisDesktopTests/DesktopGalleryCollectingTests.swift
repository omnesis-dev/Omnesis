// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of whether this Mac collects for a library kept on another computer, and of access away from home.
@MainActor
final class DesktopGalleryCollectingTests: XCTestCase {
    private typealias Devices = DesktopGalleryDevicesTests

    private static let list = "GET /admin/devices"
    private static let impact = "GET /admin/devices/local/forget-impact"
    private static let sources = PortalFixture.Reply.json(#"""
    {"fingerprint":"\#(String(repeating: "a", count: 64))","sources":[
      {"id":"notes:local","type":"notes","multiDeviceMode":"single","otherDeviceCount":0,"deleteScope":"source"},
      {"id":"mail:maya","type":"mail","multiDeviceMode":"replicated","otherDeviceCount":1,"deleteScope":"none"}]}
    """#)
    private static let lost = Devices.device("local", "Desk", "collector", online: false, reconnect: true)

    /// A Mac that joined the library on "Studio iMac", at Settings › General › Collecting on this Mac.
    private func photograph(
        _ name: String, collecting: Bool = true, _ answers: DesktopGalleryLibrary.Answers = [:], at place: DesktopStore.Destination? = nil,
        prepare: @escaping (DesktopGalleryPage, RuntimeBridge) async throws -> Void
    ) async throws {
        let bridge = Locked<RuntimeBridge?>(nil)
        try await DesktopGallery.photograph("gallery-collecting-" + name) {
            let service = RuntimeBridge()
            bridge.withLock { $0 = service }
            let library = try await DesktopGalleryLibrary(
                [Self.list: Devices.roster(Devices.desk), Self.impact: Self.sources].merging(answers) { $1 },
                mode: "joined", collecting: collecting, bridge: service
            )
            library.store.state = DesktopState(
                phase: .ready, mode: "joined", connection: library.fixture.api.connection, homeName: "Studio iMac", encrypted: true,
                installationId: "desktop-0000000000000001", collecting: collecting
            )
            library.store.api = library.fixture.api
            // A library that refuses this Mac refuses it again when the app asks a moment later.
            await library.store.refreshPrerequisiteMetadata()
            library.store.openURL = { _ in true }
            library.store.openAccountPage = { _ in }
            library.store.closeAccountPage = {}
            if let place { return library.at(place) }
            library.store.openCollecting()
            return library.scene
        } prepare: { page in
            try await prepare(page, XCTUnwrap(bridge.withLock { $0 }))
        }
    }

    func testWhetherThisMacCollects() async throws {
        try await photograph("on") { page, _ in
            try await page.shows(id: "collecting-stop")
        }
        try await photograph("off", collecting: false) { page, _ in
            try await page.shows(id: "collecting-start")
        }
        try await photograph("start-failed", collecting: false) { page, _ in
            try await page.press("collecting-start")
            try await page.shows("This Mac couldn’t start collecting. Try again.")
        }
    }

    func testStopping() async throws {
        try await photograph("stop-keep") { page, _ in
            try await page.press("collecting-stop")
            try await page.shows(id: "collecting-data-keep")
        }
        try await photograph("stop-delete") { page, _ in
            try await page.press("collecting-stop")
            try await page.press("collecting-data-delete")
            try await page.shows("Stop and Delete…")
        }
        try await photograph("stop-question") { page, _ in
            try await page.press("collecting-stop")
            try await page.press("collecting-data-delete")
            try await page.press("collecting-confirm-stop")
            try await page.shows("Stop collecting and delete what this Mac collected?")
        }
        let changed = PortalFixture.Reply.status(409, #"{"error":"The sources changed.","code":"DEVICE_FORGET_IMPACT_CHANGED"}"#)
        try await photograph("stop-changed", ["DELETE /admin/devices/local": changed]) { page, _ in
            try await page.press("collecting-stop")
            try await page.press("collecting-confirm-stop")
            try await page.shows("The sources on this Mac changed. Review them and choose again.")
        }
    }

    func testReconnecting() async throws {
        let answers = [Self.list: Devices.roster(Self.lost)]
        try await photograph("reconnect", answers) { page, _ in
            try await page.shows(id: "collecting-reconnect")
        }
        let removed = Devices.device("local", "Desk", "collector", online: false, removed: true)
        try await photograph("removed", [Self.list: Devices.roster(removed)]) { page, _ in
            try await page.shows(id: "collecting-reconnect")
        }
        try await photograph("signing-in", answers) { page, bridge in
            try await page.shows(id: "collecting-reconnect")
            let envelope = #"""
            {"version":1,"event":"interaction","interaction":{"id":"collect-1","kind":"accountConnect","intent":"find","role":"collector",
              "stage":"signIn","url":"https://relay.example.com/sign-in","code":"ABCD-EFGH","connectUrl":"https://relay.example.com/c"}}
            """#
            try bridge.onEnvelope?(JSONDecoder().decode(BridgeEnvelope.self, from: Data(envelope.utf8)))
            try await page.shows("ABCD-EFGH")
        }
        try await photograph("devices", answers, at: .devices) { page, _ in
            try await page.shows("Needs reconnecting")
        }
    }

    // MARK: While no library is open

    func testWhileTheLibraryIsAway() async throws {
        for (name, state, id) in [
            ("away", #"{"phase":"waiting","mode":"joined","collecting":true}"#, "collecting-on"),
            ("stopped", #"{"phase":"waiting","mode":"joined","collecting":true,"stopped":true}"#, "collecting-stopped"),
        ] {
            try await DesktopGallery.photograph("gallery-collecting-" + name) {
                let background = try DesktopGalleryBackground(state, setUp: true)
                background.store.openSettings("general")
                return background.scene
            } prepare: { page in
                try await page.press(titled: "Collects from this Mac")
                try await page.shows(id: id)
            }
        }
    }

    // MARK: Access away from home

    func testAccessAwayFromHome() async throws {
        func relay(_ tunnel: String) -> DesktopGalleryLibrary.Answers {
            ["GET /admin/cloud-relay": .json(#"""
            {"enabled":true,"account":{"linked":true},"tunnel":{"state":"\#(tunnel)"},"certificate":{"state":"valid"},
             "publicMcp":{"ready":\#(tunnel == "online"),"url":"https://library.example.com/mcp"}}
            """#)]
        }
        for (name, tunnel, route, text) in [
            ("ready", "online", "ready", "Your devices can reach your library"),
            ("blocked", "offline", "unavailable", "Other devices can’t reach your library"),
            ("reconnecting", "connecting", "checking", "Reconnecting…"),
        ] {
            try await DesktopGallery.photograph("gallery-away-" + name) {
                try await DesktopGalleryLibrary(relay(tunnel), route: route).at(.settings)
            } prepare: { page in
                try await page.press(titled: "Access away from home")
                try await page.shows(text)
            }
        }
    }

    func testAccessAwayFromHomeThatCannotBeChecked() async throws {
        func connection(_ name: String, _ answers: DesktopGalleryLibrary.Answers, then: @MainActor (DesktopGalleryPage) async throws -> Void) async throws {
            try await DesktopGallery.photograph("gallery-away-" + name) {
                try await DesktopGalleryLibrary(answers, route: "unavailable").at(.settings)
            } prepare: { page in
                try await page.press(titled: "Access away from home")
                try await then(page)
            }
        }
        try await connection("unanswered", ["GET /admin/cloud-relay": .status(503)]) { page in
            try await page.shows("Omnesis couldn’t check the connection. It keeps trying.")
        }
        try await connection("reconnect-failed", [
            "GET /admin/cloud-relay": .json(#"{"enabled":true,"account":{"linked":true},"tunnel":{"state":"offline"}}"#),
            "POST /admin/cloud-relay/reconnect": .status(500),
        ]) { page in
            try await page.press("library-connection-reconnect")
            try await page.shows("The connection couldn’t be renewed. Check that this Mac is online, then try again.")
            try await page.shows("Other devices can’t reach your library")
        }
    }
}
