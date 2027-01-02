// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopWatchTests: XCTestCase {
    private typealias Fixtures = DesktopWatchFixtures

    /// The connection of the watch a test opened.
    private var context: DesktopAPIContext!

    private func summary(_ json: String) throws -> DesktopWatchSummary {
        try DesktopWatchSummary(JSONDecoder().decode(WatchRecord.self, from: Data(json.utf8)))
    }

    /// A library that answers from `answers`, which a test may change.
    private func library(_ answers: Locked<[String: PortalFixture.Reply]>) throws -> PortalFixture {
        try PortalFixture { request in
            answers.withLock { $0["\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"] } ?? .status(404)
        }
    }

    private func bodies(_ fixture: PortalFixture, _ method: String, _ path: String) -> [[String: String]] {
        fixture.requests.filter { $0.httpMethod == method && $0.url?.path == path }.map {
            (try? JSONDecoder().decode([String: String].self, from: $0.httpBody ?? Data())) ?? [:]
        }
    }

    // MARK: Words

    func testWhatARowSays() throws {
        let watch = try summary(Fixtures.row())
        XCTAssertEqual(watch.title, "Ferry times change")
        XCTAssertEqual(watch.asked, "Tell me when the ferry timetable changes")
        XCTAssertEqual(watch.found, "Desk helper · 2 matches")
        XCTAssertNil(watch.badge(Fixtures.features))
        XCTAssertEqual(try summary(Fixtures.row(matches: 1, more: "")).found, "1 match")
        let unnamed = try summary(Fixtures.row("w2", " ", matches: 0, more: ""))
        XCTAssertEqual(unnamed.title, "w2-name")
        XCTAssertEqual(unnamed.found, "No matches yet")
    }

    func testOnlyAWatchSomebodyPausedGoesOn() throws {
        let features = Fixtures.features
        func paused(_ by: String) throws -> DesktopWatchSummary {
            try summary(Fixtures.row(status: "paused", more: ",\"pausedBy\":\(by)," + Fixtures.keeper))
        }
        XCTAssertEqual(try paused(#""owner""#).badge(features)?.1, "Paused by you")
        XCTAssertEqual(try paused(#""agent""#).badge(features)?.1, "Paused by Desk helper")
        XCTAssertTrue(try paused(#""agent""#).offersPause(features))
        XCTAssertEqual(try paused("null").badge(features)?.1, "Stopped")
        XCTAssertFalse(try paused("null").offersPause(features))
        XCTAssertEqual(try summary(Fixtures.row(status: "retired")).badge(features)?.1, "Finished")
        XCTAssertEqual(try summary(Fixtures.row(status: "compiling")).badge(features)?.1, "Being prepared")
        XCTAssertEqual(try summary(Fixtures.row(more: #","awaitingTaskConfirmation":true"#)).badge(features)?.1, "Needs you")
    }

    func testAWatchWhoseSourceChangedNeedsTheOwner() throws {
        let watch = try summary(Fixtures.row(status: "paused", more: #","stoppedCause":"drifted","# + Fixtures.keeper))
        XCTAssertEqual(watch.badge(Fixtures.features)?.1, "Needs you")
        XCTAssertFalse(watch.offersPause(Fixtures.features))
    }

    /// Such a library does not say who paused a watch, and refuses a pause from an app.
    func testALibraryThatPredatesPausingFromAnApp() throws {
        let older = DesktopApprovalFeatures(watches: true)
        let watch = try summary(Fixtures.row(status: "paused", more: ""))
        XCTAssertEqual(watch.badge(older)?.1, "Paused")
        XCTAssertFalse(watch.stopped(older))
        XCTAssertFalse(watch.offersPause(older))
        XCTAssertFalse(try summary(Fixtures.row()).offersPause(older))
    }

    func testWhereMatchesGo() {
        func route(_ kind: String, format: String? = nil, suspended: Bool = false, open: Bool = false) -> String {
            DesktopWatchWords.route(
                WatchRoute(kind: kind, host: "hooks.example.com", format: format, suspended: suspended, open: open), app: "Desk helper"
            )
        }
        XCTAssertEqual(route("poll"), "Matches wait until Desk helper next checks for them.")
        XCTAssertEqual(route("stream", open: true), "Matches go to Desk helper, which is connected now.")
        XCTAssertEqual(route("watch_hook", format: "claude_task"), "Matches go to this watch’s Claude task.")
        XCTAssertEqual(
            route("watch_hook", format: "signed", suspended: true),
            "Matches go to this watch’s webhook at hooks.example.com. It is suspended after a day of failed deliveries."
        )
        XCTAssertTrue(DesktopWatchWords.route(nil, app: "Desk helper").hasPrefix("Nothing receives this watch’s matches"))
    }

    func testWhatBecameOfAMatch() throws {
        func status(_ delivery: String?, forced: Bool = false) throws -> String? {
            let sent = delivery.map { #","delivery":\#($0)"# } ?? ""
            let json = #"{"seq":1,"firedAt":"2026-03-01T10:00:00Z","forced":\#(forced)\#(sent)}"#
            return try DesktopWatchWords.status(JSONDecoder().decode(WatchFiringRecord.self, from: Data(json.utf8)), app: "Desk helper")?.1
        }
        XCTAssertEqual(try status(nil), "Recorded only")
        XCTAssertEqual(try status(nil, forced: true), "Test")
        XCTAssertEqual(try status(Fixtures.received("sending")), "Waiting for Desk helper")
        XCTAssertEqual(try status(Fixtures.received("handled")), "Desk helper asked Omnesis about it")
        XCTAssertEqual(try status(Fixtures.received("no_route")), "Nothing received it")
        XCTAssertEqual(try status(#"{"kind":"omnesis-notify","delivered":1}"#), "Notified you")
        XCTAssertEqual(try status(#"{"kind":"omnesis-notify","delivered":0}"#), "Not delivered")
        XCTAssertEqual(try status(#"{"kind":"agent-wake","delivered":1}"#), "Sent to Desk helper")
    }

    // MARK: The list

    func testAChangeIsFollowedByWhatTheLibrarySays() async throws {
        let answers = Locked(["GET " + Fixtures.root: Fixtures.list(Fixtures.row())])
        let fixture = try library(answers)
        defer { fixture.cleanup() }
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        let list = DesktopWatchList()
        await list.load(context)
        let watch = try XCTUnwrap(list.watches?.first)
        await list.setPaused(true, watch, context: context)
        XCTAssertNotNil(list.changeFailure, "The library refused it")
        XCTAssertEqual(list.watches?.first?.status, "active")
        answers.withLock {
            $0["DELETE " + Fixtures.path] = .json("{}")
            $0["GET " + Fixtures.root] = Fixtures.list()
        }
        await list.remove(watch, context: context)
        XCTAssertNil(list.changeFailure)
        XCTAssertEqual(list.watches, [])
        answers.withLock { $0["GET " + Fixtures.root] = .status(500) }
        await list.load(context)
        XCTAssertEqual(list.failure, "Your watches could not be loaded.")
        XCTAssertEqual(list.watches, [], "What was read stays")
    }

    // MARK: One watch

    private func opened(_ answers: Locked<[String: PortalFixture.Reply]>) async throws
        -> (DesktopWatchModel, PortalFixture) {
        let fixture = try library(answers)
        context = DesktopAPIContext(api: fixture.api, id: 1)
        let model = DesktopWatchModel(watchId: "w1")
        await model.load(context)
        return (model, fixture)
    }

    func testItsNameAndRequestComeFromItsDefinition() async throws {
        let (model, fixture) = try await opened(Locked([
            "GET " + Fixtures.path: Fixtures.detail(), "GET " + Fixtures.path + "/firings": Fixtures.firings(),
            "GET " + Fixtures.path + "/instructions": Fixtures.instructions,
        ]))
        defer { fixture.cleanup() }
        let watch = try DesktopWatchSummary(XCTUnwrap(model.page))
        XCTAssertEqual(watch.title, "Ferry times change")
        XCTAssertEqual(watch.request, "Tell me when the ferry timetable changes")
        XCTAssertEqual(watch.keeper?.name, "Desk helper")
        XCTAssertEqual(model.instructions?.current?.instructions, "Say which crossing changed.")
        XCTAssertEqual(model.firings, [])
    }

    func testOnlyTheTaskThatWasShownIsConfirmed() async throws {
        let confirm = Fixtures.path + "/hook/confirm"
        let answers = Locked([
            "GET " + Fixtures.path: Fixtures.detail(delivery: Fixtures.route(hook: Fixtures.task())),
            "GET " + Fixtures.path + "/hook": Fixtures.hook(Fixtures.task("t9")), "POST " + confirm: .json("{}"),
        ])
        let (model, fixture) = try await opened(answers)
        defer { fixture.cleanup() }
        let shown = try XCTUnwrap(model.page?.delivery?.hook)
        try? await model.confirmTask(shown, context: context)
        XCTAssertEqual(model.notice, "This task changed or was already decided. Look at it again.")
        XCTAssertTrue(bodies(fixture, "POST", confirm).isEmpty)
        answers.withLock { $0["GET " + Fixtures.path + "/hook"] = Fixtures.hook(Fixtures.task()) }
        try await model.confirmTask(shown, context: context)
        XCTAssertEqual(bodies(fixture, "POST", confirm), [["askGrantId": "c1"]])
        XCTAssertNil(model.notice)
    }

    func testResumingAcceptsWhatChanged() async throws {
        let answers = Locked(["GET " + Fixtures.path: Fixtures.drifted()])
        let (model, fixture) = try await opened(answers)
        defer { fixture.cleanup() }
        XCTAssertEqual(
            watchDriftSentences(model.page?.drift),
            ["Example Calendar now also includes: Attachment. If you resume, this watch checks those too."]
        )
        try? await model.restamp(context: context)
        XCTAssertEqual(model.changeFailure, "This watch could not be resumed.")
        answers.withLock {
            $0["POST " + Fixtures.path + "/restamp"] = .json("{}")
            $0["GET " + Fixtures.path] = Fixtures.detail()
        }
        try await model.restamp(context: context)
        XCTAssertNil(model.changeFailure)
        XCTAssertEqual(model.page?.status, "active")
    }

    func testARemovedTaskIsNamed() async throws {
        let (model, fixture) = try await opened(Locked([
            "GET " + Fixtures.path: Fixtures.detail(delivery: Fixtures.route(hook: Fixtures.task())),
            "DELETE " + Fixtures.path + "/hook": .json("{}"),
        ]))
        defer { fixture.cleanup() }
        try await model.declineTask(XCTUnwrap(model.page?.delivery?.hook), context: context)
        XCTAssertEqual(fixture.requests.last { $0.httpMethod == "DELETE" }?.url?.query, "awaitingHookId=h1")
    }

    func testARefusedNotificationTurnsTheSwitchBack() async throws {
        let answers = Locked(["GET " + Fixtures.path: Fixtures.own(notifies: false)])
        let (model, fixture) = try await opened(answers)
        defer { fixture.cleanup() }
        XCTAssertFalse(model.notifies)
        await model.setNotifies(true, context: context)
        XCTAssertFalse(model.notifies)
        XCTAssertEqual(model.changeFailure, "This could not be changed.")
        answers.withLock {
            $0["PUT " + Fixtures.path + "/delivery"] = .json("{}")
            $0["GET " + Fixtures.path] = Fixtures.own(notifies: true)
        }
        await model.setNotifies(true, context: context)
        XCTAssertTrue(model.notifies)
        XCTAssertEqual(bodies(fixture, "PUT", Fixtures.path + "/delivery").last, ["kind": "omnesis-notify"])
    }

    func testShowMoreAsksForTwiceAsMany() async throws {
        let many = (1 ... DesktopWatchModel.step).map { Fixtures.firing($0, at: Date(timeIntervalSince1970: 1_900_000_000)) }
        let reply = PortalFixture.Reply.json(#"{"firings":[\#(many.joined(separator: ","))]}"#)
        let (model, fixture) = try await opened(Locked([
            "GET " + Fixtures.path: Fixtures.detail(), "GET " + Fixtures.path + "/firings": reply,
        ]))
        defer { fixture.cleanup() }
        XCTAssertTrue(model.hasMore)
        await model.showMore(context)
        XCTAssertEqual(fixture.requests.last { $0.url?.path.hasSuffix("/firings") == true }?.url?.query, "limit=50")
        XCTAssertFalse(model.hasMore, "The library had no more than it gave the first time")
    }

    // MARK: The destination

    private func draft(_ hook: String?) throws -> DesktopWatchDestinationDraft {
        let hook = try hook.map { try JSONDecoder().decode(WatchHook.self, from: Data($0.utf8)) }
        return DesktopWatchDestinationDraft(
            DesktopWatchDestination(watchId: "w1", hook: hook, grantId: "c1", keeper: "Desk helper", connections: [])
        )
    }

    func testADestinationIsSavedOnceNothingIsMissing() throws {
        var draft = try draft(nil)
        XCTAssertEqual(draft.format, .keeper)
        XCTAssertFalse(draft.ready, "Matches already go to the assistant that asked")
        draft.format = .signed
        XCTAssertFalse(draft.ready)
        draft.address = " https://hooks.example.com/ferry "
        XCTAssertEqual(draft.choice, .signed(url: "https://hooks.example.com/ferry"))
        draft.format = .claudeTask
        XCTAssertFalse(draft.ready, "A task needs its token")
        draft.token = "made-up"
        XCTAssertEqual(
            draft.choice, .claudeTask(url: "https://hooks.example.com/ferry", token: "made-up", askGrantId: "c1")
        )
    }

    func testAnAddressCanGoBackToTheAssistant() throws {
        var draft = try draft(Fixtures.webhook)
        XCTAssertEqual(draft.format, .signed)
        XCTAssertEqual(draft.address, "https://hooks.example.com/ferry")
        draft.format = .keeper
        XCTAssertTrue(draft.ready)
    }
}
