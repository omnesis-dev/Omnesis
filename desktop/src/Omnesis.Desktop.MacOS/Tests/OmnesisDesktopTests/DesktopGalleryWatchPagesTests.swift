// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Pictures of the watches of a library, of one watch, and of where its matches go.
@MainActor
final class DesktopGalleryWatchPagesTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess
    private typealias Fixtures = DesktopWatchFixtures

    private static let list = "GET " + Fixtures.root
    private static let page = "GET " + Fixtures.path

    private static var matches: PortalFixture.Reply {
        let now = Date()
        let seen = Fixtures.received("handled", #","askedAt":\#(Access.millis(-3500))"#)
        let failed = #"{"kind":"agent-wake","delivered":0,"error":"The address did not answer"}"#
        return Fixtures.firings(
            Fixtures.firing(3, at: now.addingTimeInterval(-3600), documents: [("d1", "New winter timetable")], delivery: seen),
            Fixtures.firing(
                2, at: now.addingTimeInterval(-100_000), documents: [("d2", "Crossing cancelled"), ("d3", "Later crossing added")],
                delivery: Fixtures.received("delivered")
            ),
            Fixtures.firing(1, at: now.addingTimeInterval(-400_000), delivery: failed)
        )
    }

    private static var usual: Access.Answers {
        [
            list: Fixtures.list(Fixtures.row()), page: Fixtures.detail(), page + "/firings": matches,
            page + "/instructions": Fixtures.instructions, page + "/hook": Fixtures.hook(),
        ]
    }

    /// Opens the Watches page from Assistants, as a person does.
    private func photograph(
        _ name: String, _ answers: Access.Answers = [:],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await Access.photograph("watches-" + name, Self.usual.merging(answers) { $1 }, at: .assistants) { store in
            store.approvals.features = Fixtures.features
        } prepare: { page, library in
            try await page.press("assistant-watches")
            try await prepare(page, library)
        }
    }

    /// Opens the page of the one watch in the list.
    private func photographOne(
        _ name: String, _ answers: Access.Answers = [:],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await photograph(name, answers) { page, library in
            try await page.press(titled: "Ferry times change")
            try await page.shows(id: "watch-remove")
            try await prepare(page, library)
        }
    }

    // MARK: The list

    func testYourWatches() async throws {
        let rows = Fixtures.list(
            Fixtures.row(),
            Fixtures.row("w2", "Marathon entry opens", status: "paused", matches: 0, more: #","pausedBy":"owner""#),
            Fixtures.row("w3", "Studio Northstar invoice", status: "paused", matches: 1),
            Fixtures.row("w4", "A task to confirm", matches: 0, more: #","awaitingTaskConfirmation":true,"# + Fixtures.keeper),
            Fixtures.row("w5", "Concert tickets", status: "retired", matches: 4)
        )
        try await photograph("list", [Self.list: rows]) { page, _ in
            try await page.shows("Paused by you")
            try await page.shows("Stopped")
            try await page.shows("Finished")
        }
        try await photograph("none", [Self.list: Fixtures.list()]) { page, _ in try await page.shows("No watches yet") }
    }

    func testWatchesThatCannotBeRead() async throws {
        try await photograph("failed", [Self.list: .status(500)]) { page, _ in
            try await page.shows("Your watches could not be loaded.")
        }
        try await photograph("offline") { page, library in
            library.answer("POST " + Fixtures.path + "/pause", .unreachable)
            library.answer(Self.list, .unreachable)
            try await page.choose("Pause", fromMenu: "Actions for the watch Ferry times change")
            try await page.shows("Your library can’t be reached right now.")
        }
    }

    func testChangingOneFromItsRow() async throws {
        try await photograph("change-failed") { page, library in
            library.answer("POST " + Fixtures.path + "/pause", .status(500))
            try await page.choose("Pause", fromMenu: "Actions for the watch Ferry times change")
            try await page.shows("This watch could not be changed.")
        }
        try await photograph("remove") { page, _ in
            try await page.choose("Remove…", fromMenu: "Actions for the watch Ferry times change")
            try await page.shows("Remove “Ferry times change”?")
        }
    }

    func testWatchesAreOfferedOnlyWhenTheyAreOn() async throws {
        try await Access.photograph("assistants-with-watches", at: .assistants) { store in
            store.approvals.features = Fixtures.features
        } prepare: { page, _ in try await page.shows(id: "assistant-watches") }
        try await Access.photograph("assistants-without-watches", at: .assistants) { page, _ in
            try await page.shows(id: "assistant-connect")
            let content = try XCTUnwrap(page.window.contentView)
            XCTAssertNil(try? DesktopAccessibilityDriver.element("assistant-watches", in: content))
        }
    }

    // MARK: One watch

    func testOneWatch() async throws {
        try await photographOne("one") { page, _ in
            try await page.shows("Say which crossing changed.")
            try await page.shows("New winter timetable")
        }
        try await photographOne("one-matches") { page, _ in
            try await page.shows("2 items")
            try await page.reveal(text: "The condition was met")
        }
        try await photographOne("one-new", [Self.page + "/firings": Fixtures.firings()]) { page, _ in
            try await page.reveal("watch-matches-none")
        }
    }

    func testOneThatOnlyNotifiesYou() async throws {
        let sent = #"{"kind":"omnesis-notify","delivered":1}"#
        let match = Fixtures.firing(1, at: Date(timeIntervalSinceNow: -3600), documents: [("d1", "New winter timetable")], delivery: sent)
        let answers = [
            Self.page: Fixtures.own(notifies: true), Self.list: Fixtures.list(Fixtures.row(more: "")),
            Self.page + "/firings": Fixtures.firings(match),
        ]
        try await photographOne("own", answers) { page, _ in
            try await page.shows(id: "watch-notify")
            try await page.shows("Notified you")
        }
    }

    func testOneThatOmnesisStopped() async throws {
        try await photographOne("stopped", [Self.page: Fixtures.detail(status: "paused")]) { page, _ in
            try await page.shows(id: "watch-repair")
        }
    }

    func testOneWhoseSourceChanged() async throws {
        try await photographOne("drifted", [Self.page: Fixtures.drifted()]) { page, _ in
            try await page.shows(id: "watch-drift-resume")
            try await page.hides("Open the Web Page")
        }
        try await photographOne("drifted-resumed", [Self.page: Fixtures.drifted()]) { page, library in
            library.answer("POST " + Fixtures.path + "/restamp", .json("{}"))
            library.answer(Self.page, Fixtures.detail())
            try await page.press("watch-drift-resume")
            try await page.shows(id: "watch-pause")
            XCTAssertTrue(library.wasAsked("POST " + Fixtures.path + "/restamp"))
        }
        try await photographOne("drifted-gone", [Self.page: Fixtures.drifted(validates: false)]) { page, _ in
            try await page.shows(id: "watch-repair")
        }
    }

    func testOneThatCannotBeRead() async throws {
        let gone = [Self.page: PortalFixture.Reply.status(404), Self.page + "/firings": .status(404)]
        try await photograph("one-gone", gone) { page, _ in
            try await page.press(titled: "Ferry times change")
            try await page.shows("This watch could not be loaded. It may have been removed.")
            try await page.hides("Remove…")
        }
        try await photographOne("one-offline") { page, library in
            try await page.shows("New winter timetable")
            library.answer("POST " + Fixtures.path + "/pause", .unreachable)
            library.answer(Self.page, .unreachable)
            try await page.press("watch-pause")
            try await page.shows("Your library can’t be reached right now.")
        }
    }

    func testRemovingOneGoesBackToTheList() async throws {
        try await photographOne("removed") { page, library in
            library.answer("DELETE " + Fixtures.path, .json("{}"))
            library.answer(Self.list, Fixtures.list())
            try await page.press("watch-remove")
            try await page.press(titled: "Remove Watch")
            try await page.shows("No watches yet")
        }
    }

    // MARK: Its task

    func testATaskWaitsForYou() async throws {
        let waiting = [Self.page: Fixtures.detail(delivery: Fixtures.route(hook: Fixtures.task()))]
        try await photographOne("task", waiting) { page, _ in try await page.reveal("watch-task-confirm") }
        try await photographOne("task-changed", waiting) { page, library in
            library.answer(Self.page + "/hook", Fixtures.hook(Fixtures.task("t9")))
            try await page.press("watch-task-confirm")
            try await page.shows("This task changed or was already decided. Look at it again.")
            try await page.reveal("watch-notice")
        }
    }

    // MARK: Where its matches go

    private func photographDestination(
        _ name: String, _ answers: Access.Answers = [:],
        prepare: @escaping (DesktopGalleryPage, DesktopGalleryLibrary) async throws -> Void
    ) async throws {
        try await photographOne(name, answers) { page, library in
            try await page.press("watch-destination-change")
            try await page.shows(id: "watch-destination-save")
            try await prepare(page, library)
        }
    }

    private static let sentToAnAddress = Fixtures.route(
        #"{"kind":"watch_hook","format":"signed","host":"hooks.example.com"}"#, hook: Fixtures.webhook
    )

    private func chooseWebhook(on page: DesktopGalleryPage) async throws {
        try await page.press(titled: "A signed webhook\nAny address of yours. A private one may use plain http.")
        try await page.type("https://hooks.example.com/ferry", into: "watch-destination-url")
    }

    func testSendingMatchesToAnAddress() async throws {
        try await photographDestination("destination") { page, _ in
            XCTAssertFalse(try page.enabled("watch-destination-save"))
        }
        try await photographDestination("destination-webhook") { page, _ in
            try await self.chooseWebhook(on: page)
            XCTAssertTrue(try page.enabled("watch-destination-save"))
        }
        try await photographDestination("destination-task") { page, _ in
            try await page.press(titled: "A Claude scheduled task\nThe task learns what the watch saw by asking Omnesis.")
            try await page.type("https://tasks.example.com/t1", into: "watch-destination-url")
            try await page.shows(id: "watch-destination-ask")
        }
        try await photographDestination("destination-failed") { page, library in
            library.answer("PUT " + Fixtures.path + "/hook", .status(500))
            try await self.chooseWebhook(on: page)
            try await page.press("watch-destination-save")
            try await page.shows("This destination could not be saved.")
        }
    }

    func testTheSecretShownOnce() async throws {
        try await photographDestination("destination-secret") { page, library in
            library.answer("PUT " + Fixtures.path + "/hook", .json(#"{"hook":\#(Fixtures.webhook),"secret":"whsec_invented-secret"}"#))
            try await self.chooseWebhook(on: page)
            try await page.press("watch-destination-save")
            try await page.shows("whsec_invented-secret")
        }
        try await photographDestination("destination-saved") { page, library in
            library.answer("PUT " + Fixtures.path + "/hook", .json(#"{"hook":\#(Fixtures.webhook),"secret":"whsec_invented-secret"}"#))
            library.answer(Self.page, Fixtures.detail(delivery: Self.sentToAnAddress))
            try await self.chooseWebhook(on: page)
            try await page.press("watch-destination-save")
            try await page.press("watch-destination-done")
            try await page.shows("Matches go to this watch’s webhook at hooks.example.com.")
        }
    }

    func testGoingBackToTheAssistant() async throws {
        let answers = [Self.page: Fixtures.detail(delivery: Self.sentToAnAddress), Self.page + "/hook": Fixtures.hook(Fixtures.webhook)]
        try await photographDestination("destination-return", answers) { page, library in
            try await page.press(titled: "Desk helper\nThe assistant that asked for this watch.")
            try await page.press("watch-destination-save")
            try await page.shows("Send matches to Desk helper again?")
            XCTAssertFalse(library.wasAsked("DELETE " + Fixtures.path + "/hook"))
        }
    }
}
