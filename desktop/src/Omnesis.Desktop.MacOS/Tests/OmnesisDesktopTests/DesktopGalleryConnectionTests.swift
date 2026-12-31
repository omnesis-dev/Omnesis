// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// Pictures of the whole window while the connection to a library is lost, returns or can't be made.
@MainActor
final class DesktopGalleryConnectionTests: XCTestCase {
    private static let question = "When is the marathon?"

    private func photograph(_ name: String, _ state: String, says text: String) async throws {
        try await DesktopGallery.photograph("gallery-connection-" + name) { try DesktopGalleryBackground.scene(state) } prepare: { page in
            try await page.shows(text)
        }
    }

    // MARK: A question asked outside the window

    func testAQuestionWaitsForTheLibrary() async throws {
        let router = DesktopActionRouter.shared
        defer { router.pending = nil }
        for (name, state) in [("welcome-question", #"{"phase":"welcome"}"#), (
            "looking-question",
            #"{"phase":"waiting","mode":"joined"}"#
        )] {
            try await DesktopGallery.photograph("gallery-connection-" + name) {
                router.ask(Self.question)
                return try DesktopGalleryBackground.scene(state)
            } prepare: { page in
                try await page.shows("Omnesis will ask your question")
            }
        }
    }

    func testAQuestionThatWaitedTooLongIsOnlyWritten() async throws {
        let router = DesktopActionRouter.shared
        defer { router.pending = nil }
        try await DesktopGallery.photograph("gallery-connection-question-written") {
            router.pending = .init(id: UUID(), question: Self.question, sends: true, askedAt: .now - .seconds(600))
            return try await DesktopGalleryLibrary().at(.ask)
        } prepare: { page in
            try await page.shows(id: "chat-input")
            try await page.shows(Self.question)
        }
    }

    func testAQuestionWaitsForAModel() async throws {
        let router = DesktopActionRouter.shared
        defer { router.pending = nil }
        try await DesktopGallery.photograph("gallery-connection-question-model") {
            router.ask(Self.question)
            return try await DesktopGalleryLibrary(DesktopGalleryLibrary.withoutModel).at(.ask)
        } prepare: { page in
            try await page.shows(id: "chat-held-question")
            try await page.shows("Choose an AI model to get answers")
        }
    }

    // MARK: Away and back

    func testLookingStoppedAndFinishing() async throws {
        try await photograph("looking", #"{"phase":"waiting","mode":"joined"}"#, says: "Looking for your library")
        try await photograph(
            "removal-unfinished", #"{"phase":"waiting","mode":"home","retired":true,"retirement":{"mode":"keep-data","phase":"stopping"}}"#,
            says: "Review Removal"
        )
        try await photograph(
            "restore-unfinished",
            #"{"phase":"waiting","mode":"home","pending":"restore"}"#,
            says: "Your restore isn’t finished"
        )
    }

    private func reconnect(_ name: String, showing place: DesktopStore.Destination, says text: String) async throws {
        var library: DesktopGalleryLibrary?
        try await DesktopGallery.photograph("gallery-connection-" + name) {
            let open = try await DesktopGalleryLibrary()
            library = open
            return open.at(.ask)
        } prepare: { page in
            let library = try XCTUnwrap(library)
            try await page.type(Self.question, into: "chat-input")
            library.store.destination = .sources
            try await page.shows("Project archive")
            library.leaves()
            try await page.shows("Starting your library")
            await library.returns()
            try await page.shows("Project archive")
            library.store.destination = place
            try await page.shows(text)
        }
    }

    func testComingBackKeepsThePlaceAndTheWriting() async throws {
        try await reconnect("back-writing", showing: .ask, says: Self.question)
        try await reconnect("back-page", showing: .sources, says: "Project archive")
    }

    // MARK: A library that can't be opened

    func testWhyTheLibraryCannotStart() async throws {
        for (reason, title) in [
            ("damaged", "Your library is damaged"), ("settings", "Your library’s settings are damaged"),
            ("forbidden", "Omnesis can’t save in your library’s folder"), ("full", "There isn’t enough free space on this Mac"),
            ("newer", "Your library needs a newer version of Omnesis"),
        ] {
            try await photograph("start-" + reason, #"{"phase":"waiting","mode":"home","startFailure":"\#(reason)"}"#, says: title)
        }
    }

    func testAKeyThatIsMissing() async throws {
        let message = "Your library's key is no longer in your Mac's Keychain."
        try await photograph(
            "key-library", #"{"phase":"error","mode":"home","keyMissing":true,"message":"\#(message)"}"#,
            says: "Did you save a recovery key?"
        )
        try await photograph(
            "key-connection", #"{"phase":"error","mode":"joined","keyMissing":true,"message":"\#(message)"}"#,
            says: "Connect this Mac again"
        )
    }

    func testADiskThatIsNotThere() async throws {
        for asks in [false, true] {
            try await DesktopGallery.photograph(asks ? "gallery-connection-disk-question" : "gallery-connection-disk") {
                let bridge = RuntimeBridge(preparation: { _ in throw CancellationError() })
                let background = try DesktopGalleryBackground(bridge: bridge)
                background.store.missingLibrary = { URL(fileURLWithPath: "/Volumes/Travel Disk/Omnesis Library", isDirectory: true) }
                background.store.start()
                return DesktopGallery.Scene(store: background.store) { await background.store.cancelStartup() }
            } prepare: { page in
                try await page.shows(id: "missing-library-leave")
                guard asks else { return }
                try await page.press("missing-library-leave")
                try await page.shows("Set up Omnesis without this library?")
            }
        }
    }

    // MARK: Ways to the library

    func testTheNearbyConnection() async throws {
        for (state, badge) in [("finding", "Not in use"), ("ready", "On"), ("denied", "Needs permission"), ("unavailable", "Not available")] {
            try await DesktopGallery.photograph("gallery-connection-nearby-" + state) {
                try DesktopGalleryBackground.scene(#"{"phase":"waiting","mode":"joined","nearby":"\#(state)"}"#)
            } prepare: { page in
                try await page.press("setup-settings")
                try await page.shows("Nearby connection")
                try await page.shows(badge)
            }
        }
    }

    func testTheSecureAddressFailed() async throws {
        let relay = #"""
        {"enabled":true,"account":{"linked":true},"tunnel":{"state":"online"},
         "certificate":{"state":"bootstrap","lastError":"certificate-renewal-failed"},
         "publicMcp":{"ready":false,"url":"https://library.example.com/mcp"}}
        """#
        try await DesktopGallery.photograph("gallery-connection-address-failed") {
            try await DesktopGalleryLibrary(["GET /admin/cloud-relay": .json(relay)]).at(.settings)
        } prepare: { page in
            try await page.press(titled: "Access away from home")
            try await page.shows("Couldn’t secure this Mac’s address")
        }
    }
}
