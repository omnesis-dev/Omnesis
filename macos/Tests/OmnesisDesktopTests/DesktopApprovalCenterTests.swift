// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopApprovalCenterTests: XCTestCase {
    private let now = Date()

    private func answer(_ id: String, expiresIn seconds: TimeInterval = 600, status: PrivacyApprovalStatus = .pending)
        -> PrivacyApprovalSummary {
        let millis = Int64(now.timeIntervalSince1970 * 1000)
        return PrivacyApprovalSummary(
            id: id, taskId: "t-\(id)", workflowId: "w", conversationId: "c", workflowName: "Answer",
            externalAgent: PrivacyExternalAgent(displayName: "Invented assistant", integrationSlug: nil, source: .principal),
            status: status, createdAt: millis - 60000, expiresAt: millis + Int64(seconds * 1000), resolvedAt: nil
        )
    }

    private func connection(_ id: String, expiresIn seconds: TimeInterval = 600) -> AccessPendingRequest {
        let millis = Int64(now.timeIntervalSince1970 * 1000)
        return AccessPendingRequest(id: id, clientName: "Invented assistant", createdAt: millis, expiresAt: millis + Int64(seconds * 1000))
    }

    private func makeCenter() -> (DesktopApprovalCenter, () -> [String]) {
        let center = DesktopApprovalCenter()
        var posted: [String] = []
        center.notify = { posted.append($0) }
        return (center, { posted })
    }

    private func context(_ id: UInt64) throws -> DesktopAPIContext {
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"https://library.example.com","token":"invented-token"}"#.utf8)
        )
        return try DesktopAPIContext(api: DesktopAPI(connection: connection), id: id)
    }

    func testTheFirstListIsQuietAndOnlyNewItemsAreAnnouncedOnce() {
        let (center, posted) = makeCenter()
        center.apply(answers: [answer("a1")], connections: [connection("r1")], deviceRequests: [], now: now)
        XCTAssertEqual(center.count, 2)
        XCTAssertEqual(posted(), [], "What was already waiting is not announced")
        center.apply(answers: [answer("a1"), answer("a2")], connections: [connection("r1")], deviceRequests: [], now: now)
        XCTAssertEqual(posted(), ["An assistant is waiting for your approval to receive an answer."])
        center.apply(answers: [answer("a1"), answer("a2")], connections: [connection("r1")], deviceRequests: [], now: now)
        center.apply(answers: [answer("a2")], connections: [connection("r1")], deviceRequests: [], now: now)
        center.apply(answers: [answer("a1"), answer("a2")], connections: [connection("r1")], deviceRequests: [], now: now)
        XCTAssertEqual(posted().count, 1, "An item is announced once, even when it drops out of a list and returns")
    }

    func testAListThatFailedToLoadFirstIsQuietWhenItArrives() {
        let (center, posted) = makeCenter()
        center.apply(answers: [answer("a1")], now: now)
        center.apply(connections: [connection("r1"), connection("r2")], now: now)
        XCTAssertEqual(center.count, 3)
        XCTAssertEqual(posted(), [], "The first connections list was already waiting when it was read")
        center.apply(connections: [connection("r1"), connection("r2"), connection("r3")], now: now)
        XCTAssertEqual(posted(), ["An assistant is asking to connect to your library."])
    }

    func testExpiredAndAnsweredItemsAreLeftOut() {
        let (center, _) = makeCenter()
        center.apply(
            answers: [answer("live"), answer("expired", expiresIn: -1), answer("done", status: .approved)],
            connections: [connection("live-request"), connection("expired-request", expiresIn: -5)],
            now: now
        )
        XCTAssertEqual(center.answers.map(\.id), ["live"])
        XCTAssertEqual(center.connections.map(\.id), ["live-request"])
    }

    func testAnotherConnectionClearsEverythingAndStartsQuietAgain() throws {
        let (center, posted) = makeCenter()
        center.follow(try context(1))
        center.apply(answers: [answer("a1")], now: now)
        center.apply(answers: [answer("a1"), answer("a2")], now: now)
        XCTAssertEqual(posted().count, 1)
        center.failure = "Invented failure"
        center.follow(try context(2))
        XCTAssertEqual(center.count, 0)
        XCTAssertNil(center.failure)
        center.apply(answers: [answer("b1"), answer("b2")], now: now)
        XCTAssertEqual(posted().count, 1, "The new connection's first list is quiet")
        center.follow(nil)
        XCTAssertEqual(center.count, 0)
    }
}
