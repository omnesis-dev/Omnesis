// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

/// What the app goes on saying when the background service has less to say than before.
@MainActor
final class RuntimeKeptAnswersTests: XCTestCase {
    private func state(_ json: String) throws -> DesktopState {
        try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
    }

    func testALibraryOutOfReachKeepsTheLastWordOnCollecting() throws {
        let known = try state(#"{"phase":"ready","mode":"joined","installationId":"desktop-0000000000000001","collecting":true}"#)
        let away = try state(#"{"phase":"waiting","mode":"joined","message":"Looking for your library."}"#)
        let kept = away.keepingCollecting(from: known)
        XCTAssertEqual(kept.collecting, true)
        XCTAssertEqual(kept.phase, .waiting)
        XCTAssertEqual(kept.message, away.message)
        XCTAssertEqual(try state(#"{"phase":"waiting","mode":"joined","collecting":false}"#).keepingCollecting(from: known).collecting, false,
                       "A new word on collecting always wins")
        for other in [
            #"{"phase":"waiting","mode":"joined","installationId":"desktop-0000000000000002"}"#,
            #"{"phase":"waiting","mode":"joined","retired":true}"#,
            #"{"phase":"waiting","mode":"home"}"#,
            #"{"phase":"welcome"}"#,
        ] {
            XCTAssertNil(try state(other).keepingCollecting(from: known).collecting, other)
        }
    }

    func testOnlyAnExplainedRefusalIsShownInItsOwnWords() async throws {
        for (code, explained) in [("EXPLAINED", true), ("OPERATION_FAILED", false)] {
            var sent = false
            let waiter = DesktopBridgeReplyWaiter { _, _ in
                sent = true
                return "request"
            }
            let task = Task { try await waiter.request("setCollecting") }
            for _ in 0 ..< 100 where !sent {
                await Task.yield()
            }
            let reply = #"{"version":1,"id":"request","ok":false,"error":{"code":"\#(code)","message":"This Mac is already collecting for another library."}}"#
            XCTAssertTrue(try waiter.receive(JSONDecoder().decode(BridgeEnvelope.self, from: Data(reply.utf8))))
            do {
                _ = try await task.value
                XCTFail("A refused request must fail")
            } catch let failure as DesktopBridgeReplyWaiter.Failure {
                XCTAssertEqual(failure.explained, explained)
                XCTAssertEqual(failure.message, "This Mac is already collecting for another library.")
            }
        }
    }

    func testChangingLibraryAsksADifferentQuestionThanStartingAgain() {
        for role in [DesktopResetRole.home, .joined] {
            XCTAssertEqual(role.title(.reset), "Reset Omnesis on this Mac?")
            XCTAssertNotEqual(role.title(.switchLibrary), role.title(.reset))
            XCTAssertFalse(role.message(.switchLibrary).isEmpty)
            XCTAssertFalse(role.action(.switchLibrary).isEmpty)
        }
    }
}
