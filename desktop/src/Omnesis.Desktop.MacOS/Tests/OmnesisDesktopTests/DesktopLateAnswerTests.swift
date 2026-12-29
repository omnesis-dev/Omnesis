// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// An open library stays open while its computer answers late, and what the person was writing returns
/// when it does close.
@MainActor
final class DesktopLateAnswerTests: XCTestCase {
    private static let installation = "desktop-0000000000000001"

    private struct Opened {
        let store: DesktopStore
        let bridge: RuntimeBridge
        let clock: Clock
    }

    private final class Clock { var now = SuspendingClock.now }

    private func ready(port: Int = 18601, installation: String = DesktopLateAnswerTests.installation, mode: String = "joined") -> String {
        #"{"phase":"ready","mode":"\#(mode)","encrypted":true,"installationId":"\#(installation)","# +
            #""connection":{"url":"http://localhost:\#(port)","token":"fixture-token"}}"#
    }

    private func send(_ state: String, to bridge: RuntimeBridge) throws {
        try bridge.onEnvelope?(JSONDecoder().decode(BridgeEnvelope.self, from: Data(#"{"version":1,"ok":true,"result":\#(state)}"#.utf8)))
    }

    private func open(mode: String = "joined") throws -> Opened {
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true)
        let clock = Clock()
        store.outageClock = { clock.now }
        try send(ready(mode: mode), to: bridge)
        XCTAssertNotNil(store.api)
        return Opened(store: store, bridge: bridge, clock: clock)
    }

    private let late = #"{"phase":"waiting","mode":"joined","message":"Make sure the computer that keeps your library is on."}"#

    func testAShortSilenceKeepsTheOpenLibraryAndItsPages() throws {
        let opened = try open()
        let context = try XCTUnwrap(opened.store.apiContext)
        context.notes.draft = "Buy paint"
        for _ in 0 ..< 8 {
            try send(late, to: opened.bridge)
            opened.clock.now += .seconds(5)
        }
        XCTAssertTrue(opened.store.state.canOpenLibrary)
        XCTAssertTrue(opened.store.apiContext === context)
        XCTAssertTrue(context.isCurrent)
        XCTAssertEqual(context.notes.draft, "Buy paint")
        // An answer ends the silence, so the next one has its own allowance.
        try send(ready(), to: opened.bridge)
        opened.clock.now += .seconds(40)
        try send(late, to: opened.bridge)
        XCTAssertTrue(opened.store.apiContext === context)
        opened.clock.now += .seconds(45)
        try send(late, to: opened.bridge)
        XCTAssertFalse(opened.store.state.canOpenLibrary)
        XCTAssertNil(opened.store.api)
    }

    func testAStateThatAsksForThePersonAppliesAtOnce() throws {
        for state in [
            #"{"phase":"waiting","mode":"joined","stopped":true}"#,
            #"{"phase":"waiting","mode":"joined","pendingSignIn":"interactive"}"#,
            #"{"phase":"waiting","mode":"joined","pending":"update"}"#,
            #"{"phase":"waiting","retired":true}"#,
            #"{"phase":"error","mode":"joined","pairingRepairRequired":true}"#,
        ] {
            let opened = try open()
            try send(state, to: opened.bridge)
            XCTAssertNil(opened.store.api, state)
        }
    }

    func testWhatWasBeingWrittenReturnsWithTheSameLibrary() throws {
        let opened = try open()
        let store = opened.store
        let context = try XCTUnwrap(store.apiContext)
        context.notes.draft = "Buy paint"
        let chat = store.askChat(for: context)
        chat.bind(context.api, context: context)
        chat.input = "When does the paint shop open?"

        try send(late, to: opened.bridge)
        opened.clock.now += .seconds(60)
        try send(late, to: opened.bridge)
        XCTAssertNil(store.apiContext)
        XCTAssertEqual(context.notes.draft, "", "The closed connection keeps nothing")

        try send(ready(port: 18602), to: opened.bridge)
        let reopened = try XCTUnwrap(store.apiContext)
        XCTAssertFalse(reopened === context)
        XCTAssertEqual(reopened.notes.draft, "Buy paint")
        let next = store.askChat(for: reopened)
        XCTAssertFalse(next === chat)
        next.bind(reopened.api, context: reopened)
        XCTAssertEqual(next.input, "When does the paint shop open?")
    }

    func testWordsForAnUnopenedPageSurviveASecondInterruption() throws {
        let opened = try open()
        let store = opened.store
        let context = try XCTUnwrap(store.apiContext)
        let chat = store.askChat(for: context)
        chat.bind(context.api, context: context)
        chat.input = "Which paint did I choose?"
        for port in [18602, 18603] { try send(ready(port: port), to: opened.bridge) }
        let current = try XCTUnwrap(store.apiContext)
        let next = store.askChat(for: current)
        next.bind(current.api, context: current)
        XCTAssertEqual(next.input, "Which paint did I choose?")
    }

    func testWhatWasBeingWrittenNeverReachesAnotherLibrary() throws {
        for other in [ready(port: 18602, installation: "desktop-0000000000000002"), ready(port: 18602, mode: "home")] {
            let opened = try open()
            let context = try XCTUnwrap(opened.store.apiContext)
            context.notes.draft = "Buy paint"
            let chat = opened.store.askChat(for: context)
            chat.bind(context.api, context: context)
            chat.input = "Private words"
            try send(other, to: opened.bridge)
            let next = try XCTUnwrap(opened.store.apiContext)
            XCTAssertEqual(next.notes.draft, "")
            let fresh = opened.store.askChat(for: next)
            fresh.bind(next.api, context: next)
            XCTAssertEqual(fresh.input, "")
        }
    }
}
