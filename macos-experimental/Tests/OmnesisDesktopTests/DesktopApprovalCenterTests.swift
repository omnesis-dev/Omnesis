// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// Records what the approval centre would post and withdraw, instead of the system's centre.
@MainActor
final class RecordingApprovalNotifier: DesktopApprovalNotifying {
    private(set) var authorizationRequested = false
    private(set) var posted: [DesktopApprovalTarget] = []
    private(set) var withdrawals: [(kinds: Set<DesktopApprovalKind>, keeping: Set<DesktopApprovalTarget>)] = []
    /// What a notification centre holding every posted notification would still show.
    private(set) var delivered: Set<DesktopApprovalTarget> = []

    func requestAuthorizationIfNeeded() {
        authorizationRequested = true
    }

    func post(_ target: DesktopApprovalTarget) {
        posted.append(target)
        delivered.insert(target)
    }

    func withdraw(kinds: Set<DesktopApprovalKind>, keeping waiting: Set<DesktopApprovalTarget>) {
        withdrawals.append((kinds, waiting))
        delivered = delivered.filter { !kinds.contains($0.kind) || waiting.contains($0) }
    }
}

/// Invented waiting items for the approval centre's tests.
@MainActor
enum ApprovalFixtures {
    static let now = Date(timeIntervalSince1970: 1_900_000_000)
    static var millis: Int64 {
        Int64(now.timeIntervalSince1970 * 1000)
    }

    static func answer(_ id: String, expiresIn seconds: TimeInterval = 600, status: PrivacyApprovalStatus = .pending)
        -> PrivacyApprovalSummary {
        PrivacyApprovalSummary(
            id: id, taskId: "t-\(id)", workflowId: "w", conversationId: "c", workflowName: "Answer",
            externalAgent: PrivacyExternalAgent(displayName: "Invented assistant", integrationSlug: nil, source: .principal),
            status: status, createdAt: millis - 60000, expiresAt: millis + Int64(seconds * 1000), resolvedAt: nil
        )
    }

    static func connection(_ id: String, expiresIn seconds: TimeInterval = 600) -> AccessPendingRequest {
        AccessPendingRequest(id: id, clientName: "Invented assistant", createdAt: millis, expiresAt: millis + Int64(seconds * 1000))
    }

    static func device(_ id: String, status: String = "pending", expiresIn seconds: TimeInterval = 600) throws -> GatewayPairingApprovalRequest {
        let json = #"{"requestId":"\#(id)","kind":"ios","name":"Maya's phone","status":"\#(status)","verificationCode":"4821-1937","expiresAt":\#(Double(millis) + seconds * 1000)}"#
        return try JSONDecoder().decode(GatewayPairingApprovalRequest.self, from: Data(json.utf8))
    }

    static func join(_ id: String, expiresIn seconds: TimeInterval = 600) -> DesktopTailscaleJoinRequest {
        let formatter = ISO8601DateFormatter()
        return DesktopTailscaleJoinRequest(
            id: id, name: "studio-mac", machine: "studio-mac", os: "macOS", login: "maya@example.com",
            requestedAt: formatter.string(from: now), expiresAt: formatter.string(from: now.addingTimeInterval(seconds))
        )
    }

    static func watchRequest(_ id: String, status: String = "pending", expiresIn seconds: TimeInterval = 600) -> PrivacySubscriptionApprovalSummary {
        PrivacySubscriptionApprovalSummary(
            id: id, subscriptionId: "s-\(id)", workflowHandle: "invented-watch",
            integration: PrivacyExternalAgent(displayName: "Invented assistant", integrationSlug: nil, source: .token),
            status: status, interpretedCondition: PrivacyInterpretedCondition(summary: "A new invoice from Stellar Sound arrives"),
            revisionId: "r1", revision: 1, createdAt: millis, expiresAt: millis + Int64(seconds * 1000), resolvedAt: nil
        )
    }

    static func watchChange(_ watchId: String, change: String = "c1") -> DesktopWatchChange {
        DesktopWatchChange(watchId: watchId, changeId: change, name: "Invoices from Stellar Sound")
    }
}

@MainActor
final class DesktopApprovalCenterTests: XCTestCase {
    private let now = ApprovalFixtures.now
    private typealias Fixture = ApprovalFixtures

    private func makeCenter(frontmost: Bool = false) -> (DesktopApprovalCenter, RecordingApprovalNotifier) {
        let center = DesktopApprovalCenter()
        let notifier = RecordingApprovalNotifier()
        center.notifier = notifier
        center.isFrontmost = { frontmost }
        return (center, notifier)
    }

    private func context(_ id: UInt64) throws -> DesktopAPIContext {
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"https://library.example.com","token":"invented-token"}"#.utf8)
        )
        return try DesktopAPIContext(api: DesktopAPI(connection: connection), id: id)
    }

    /// Every list once, empty, so every kind has its first list.
    private func baseline(_ center: DesktopApprovalCenter) {
        center.apply(answers: [], connections: [], deviceRequests: [], joinRequests: [], watchRequests: [], watchChanges: [], now: now)
    }

    func testTheFirstListIsQuietAndOnlyNewItemsAreAnnouncedOnce() {
        let (center, notifier) = makeCenter()
        center.apply(answers: [Fixture.answer("a1")], connections: [Fixture.connection("r1")], now: now)
        XCTAssertEqual(center.count, 2)
        XCTAssertEqual(notifier.posted, [], "What was already waiting is not announced")
        center.apply(answers: [Fixture.answer("a1"), Fixture.answer("a2")], connections: [Fixture.connection("r1")], now: now)
        XCTAssertEqual(notifier.posted, [DesktopApprovalTarget(kind: .answer, id: "a2")])
        center.apply(answers: [Fixture.answer("a2")], now: now)
        center.apply(answers: [Fixture.answer("a1"), Fixture.answer("a2")], now: now)
        XCTAssertEqual(notifier.posted.count, 1, "An item is announced once, even when it drops out of a list and returns")
    }

    func testAListThatFailedToLoadFirstIsQuietWhenItArrives() {
        let (center, notifier) = makeCenter()
        center.apply(answers: [Fixture.answer("a1")], now: now)
        center.apply(connections: [Fixture.connection("r1"), Fixture.connection("r2")], now: now)
        XCTAssertEqual(center.count, 3)
        XCTAssertEqual(notifier.posted, [], "The first connections list was already waiting when it was read")
        center.apply(connections: [Fixture.connection("r1"), Fixture.connection("r2"), Fixture.connection("r3")], now: now)
        XCTAssertEqual(notifier.posted, [DesktopApprovalTarget(kind: .connection, id: "r3")])
    }

    func testEveryKindAppearsIsAnnouncedWithItsOwnIdentityAndCountsOnItsPage() throws {
        let (center, notifier) = makeCenter()
        baseline(center)
        center.apply(
            answers: [Fixture.answer("a1")], connections: [Fixture.connection("r1")],
            deviceRequests: [try Fixture.device("6f1c2b8e-1d4a-4c55-9a2e-0b7c1d2e3f40")], joinRequests: [Fixture.join("j1")],
            watchRequests: [Fixture.watchRequest("w1")], watchChanges: [Fixture.watchChange("watch-1")], now: now
        )
        XCTAssertEqual(Set(notifier.posted.map(\.kind)), Set(DesktopApprovalKind.allCases))
        XCTAssertEqual(notifier.posted.count, 6, "One notification per item, so each can be opened and withdrawn on its own")
        XCTAssertEqual(center.assistantCount, 4)
        XCTAssertEqual(center.deviceCount, 2)
        XCTAssertEqual(center.count, 6)
    }

    func testTheSidebarRowOpensTheOnlyItemItselfAndTheListWhenSeveralWait() {
        let (center, _) = makeCenter()
        var shown: [DesktopStore.Destination] = []
        center.showDestination = { shown.append($0) }
        center.apply(answers: [Fixture.answer("a1")], now: now)
        center.openWaiting()
        XCTAssertEqual(shown, [.assistants])
        XCTAssertEqual(center.opening, DesktopApprovalTarget(kind: .answer, id: "a1"))
        XCTAssertNotNil(center.takeOpening([.answer]))
        center.apply(answers: [Fixture.answer("a1"), Fixture.answer("a2")], now: now)
        center.openWaiting()
        XCTAssertEqual(shown, [.assistants, .approvals])
        XCTAssertNil(center.opening)
    }

    func testExpiredAndDecidedItemsAreLeftOut() throws {
        let (center, _) = makeCenter()
        center.apply(
            answers: [Fixture.answer("live"), Fixture.answer("expired", expiresIn: -1), Fixture.answer("done", status: .approved)],
            connections: [Fixture.connection("live-request"), Fixture.connection("expired-request", expiresIn: -5)],
            deviceRequests: [try Fixture.device("d-live"), try Fixture.device("d-writing", status: "approving"),
                             try Fixture.device("d-done", status: "approved"), try Fixture.device("d-expired", expiresIn: -1)],
            joinRequests: [Fixture.join("j-live"), Fixture.join("j-expired", expiresIn: -1)],
            watchRequests: [Fixture.watchRequest("w-live"), Fixture.watchRequest("w-done", status: "approved"),
                            Fixture.watchRequest("w-expired", expiresIn: -1)],
            now: now
        )
        XCTAssertEqual(center.answers.map(\.id), ["live"])
        XCTAssertEqual(center.connections.map(\.id), ["live-request"])
        XCTAssertEqual(center.deviceRequests.map(\.requestId), ["d-live", "d-writing"], "An approval still being written stays listed")
        XCTAssertEqual(center.joinRequests.map(\.id), ["j-live"])
        XCTAssertEqual(center.watchRequests.map(\.id), ["w-live"])
    }

    func testAnItemDecidedElsewhereHasItsNotificationWithdrawn() throws {
        let (center, notifier) = makeCenter()
        baseline(center)
        center.apply(answers: [Fixture.answer("a1")], joinRequests: [Fixture.join("j1")], watchRequests: [Fixture.watchRequest("w1")], now: now)
        XCTAssertEqual(notifier.delivered.count, 3)
        // Another Mac, the portal or a phone decided the answer and the watch; the join timed out.
        center.apply(answers: [], joinRequests: [], watchRequests: [], now: now)
        XCTAssertEqual(notifier.delivered, [], "Every Mac withdraws what stopped waiting")
        XCTAssertEqual(center.count, 0)
    }

    func testAListThatFailedToReadWithdrawsNothingOfItsKind() {
        let (center, notifier) = makeCenter()
        baseline(center)
        center.apply(answers: [Fixture.answer("a1")], connections: [Fixture.connection("r1")], now: now)
        center.apply(connections: [], now: now)
        XCTAssertEqual(notifier.delivered, [DesktopApprovalTarget(kind: .answer, id: "a1")],
                       "Answers were not read, so their notification stays")
        XCTAssertEqual(notifier.withdrawals.last?.kinds, [.connection])
    }

    func testAWatchChangeIsAnnouncedAgainWhenItsAssistantAsksForAnotherChange() {
        let (center, notifier) = makeCenter()
        baseline(center)
        center.apply(watchChanges: [Fixture.watchChange("watch-1", change: "c1")], now: now)
        center.apply(watchChanges: [Fixture.watchChange("watch-1", change: "c1")], now: now)
        XCTAssertEqual(notifier.posted.count, 1)
        center.apply(watchChanges: [Fixture.watchChange("watch-1", change: "c2")], now: now)
        XCTAssertEqual(notifier.posted, Array(repeating: DesktopApprovalTarget(kind: .watchChange, id: "watch-1"), count: 2),
                       "The same watch's notification is replaced, not added to")
    }

    func testAnotherConnectionClearsEverythingAndStartsQuietAgain() throws {
        let (center, notifier) = makeCenter()
        center.follow(try context(1))
        center.apply(answers: [Fixture.answer("a1")], now: now)
        center.apply(answers: [Fixture.answer("a1"), Fixture.answer("a2")], now: now)
        XCTAssertEqual(notifier.posted.count, 1)
        center.failure = "Invented failure"
        center.follow(try context(2))
        XCTAssertEqual(center.count, 0)
        XCTAssertNil(center.failure)
        XCTAssertNil(center.opening)
        center.apply(answers: [Fixture.answer("b1"), Fixture.answer("b2")], now: now)
        XCTAssertEqual(notifier.posted.count, 1, "The new connection's first list is quiet")
        center.follow(nil)
        XCTAssertEqual(center.count, 0)
    }

    // MARK: Opening

    func testEachKindOpensOnThePageThatDecidesIt() {
        XCTAssertEqual(DesktopApprovalKind.answer.destination, .assistants)
        XCTAssertEqual(DesktopApprovalKind.connection.destination, .assistants)
        XCTAssertEqual(DesktopApprovalKind.watchRequest.destination, .assistants)
        XCTAssertEqual(DesktopApprovalKind.watchChange.destination, .assistants)
        XCTAssertEqual(DesktopApprovalKind.device.destination, .devices)
        XCTAssertEqual(DesktopApprovalKind.tailscaleJoin.destination, .devices)
    }

    func testOpeningShowsThePlaceAndWaitsForTheItemsListBeforeHandingItOver() {
        let (center, _) = makeCenter()
        var shown: [DesktopStore.Destination] = []
        center.showDestination = { shown.append($0) }
        let target = DesktopApprovalTarget(kind: .watchRequest, id: "w1")
        center.open(target)
        XCTAssertEqual(shown, [.assistants])
        XCTAssertNil(center.takeOpening([.watchRequest]), "Before the watch list arrives the item stays waiting to open")
        XCTAssertNil(center.takeOpening([.device]), "Another page never takes it")
        center.apply(watchRequests: [Fixture.watchRequest("w1")], now: now)
        XCTAssertEqual(center.takeOpening([.watchRequest, .watchChange]), target)
        XCTAssertNil(center.opening)
    }

    func testOpeningAnItemDecidedElsewhereSaysSo() {
        let (center, _) = makeCenter()
        baseline(center)
        center.open(DesktopApprovalTarget(kind: .answer, id: "gone"))
        XCTAssertNil(center.takeOpening([.answer]))
        XCTAssertNil(center.opening)
        XCTAssertEqual(center.failure, "That request was already answered or has expired.")
    }

    func testAnAssistantAskingToConnectOpensAtOnceOnlyWhileOmnesisIsInFront() {
        let (behind, _) = makeCenter(frontmost: false)
        baseline(behind)
        behind.apply(answers: [Fixture.answer("a1")], connections: [Fixture.connection("r1")], now: now)
        XCTAssertNil(behind.opening, "In the background the notification is the prompt")

        let (front, notifier) = makeCenter(frontmost: true)
        var shown: [DesktopStore.Destination] = []
        front.showDestination = { shown.append($0) }
        baseline(front)
        front.apply(answers: [Fixture.answer("a1")], now: now)
        XCTAssertNil(front.opening, "A held answer waits behind the strip")
        front.apply(connections: [Fixture.connection("r1")], now: now)
        XCTAssertEqual(front.opening, DesktopApprovalTarget(kind: .connection, id: "r1"))
        XCTAssertEqual(shown, [.assistants])
        XCTAssertEqual(notifier.posted.count, 2, "It is still listed in Notification Centre, where a decision elsewhere withdraws it")
    }
}
