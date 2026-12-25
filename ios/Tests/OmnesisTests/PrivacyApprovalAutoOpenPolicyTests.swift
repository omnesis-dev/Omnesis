// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A held answer expires, so a decision that is already waiting opens itself
/// when the app becomes active rather than waiting to be found. The rule is
/// kept out of the view so the two things that make it safe — never displacing
/// an explicit destination, and never reopening a dismissed review in the same foreground — are stated
/// once and can be checked.
final class PrivacyApprovalAutoOpenPolicyTests: XCTestCase {
    private func shouldPresent(
        pendingCount: Int = 1,
        paired: Bool = true,
        alreadyPresenting: Bool = false,
        pushPending: Bool = false,
        pushRoutedMeanwhile: Bool = false,
        capturePending: Bool = false,
        signInPageOpen: Bool = false
    )
        -> Bool {
        PrivacyApprovalAutoOpenPolicy.shouldPresent(
            pendingCount: pendingCount,
            paired: paired,
            occupancy: PrivacyApprovalAutoOpenPolicy.Occupancy(
                alreadyPresenting: alreadyPresenting,
                pushPending: pushPending,
                pushRoutedMeanwhile: pushRoutedMeanwhile,
                capturePending: capturePending,
                signInPageOpen: signInPageOpen
            )
        )
    }

    func testOneWaitingDecisionOnAnIdleAppOpens() {
        XCTAssertTrue(shouldPresent())
    }

    func testNothingWaitingOpensNothing() {
        XCTAssertFalse(shouldPresent(pendingCount: 0))
    }

    /// A notification tap named where the app should be. Opening a different
    /// decision over it would answer a question the owner did not ask, and
    /// would make the tapped one unreachable behind a sheet.
    func testAQueuedPushTargetWins() {
        XCTAssertFalse(shouldPresent(pushPending: true))
    }

    /// A tap that arrived while the ledger was being read is consumed by the
    /// Privacy screen before the read returns, so nothing is pending by the
    /// time the decision would present. The owner was still routed somewhere
    /// they asked for, and that still wins.
    func testAPushRoutedDuringTheLookupWins() {
        XCTAssertFalse(shouldPresent(pushRoutedMeanwhile: true))
    }

    /// A Lock Screen / Control Center capture is the same kind of explicit
    /// instruction, and the owner is mid-thought when it lands.
    func testAFreshCaptureWins() {
        XCTAssertFalse(shouldPresent(capturePending: true))
    }

    /// Coming back from another app with a code must find the provider's page
    /// still there, not a review in its place.
    func testAnOpenSignInPageStays() {
        XCTAssertFalse(shouldPresent(signInPageOpen: true))
    }

    func testNothingIsOpenedOverSomethingAlreadyPresented() {
        XCTAssertFalse(shouldPresent(alreadyPresenting: true))
    }

    /// An unpaired app has no gateway to hold a decision, and shows onboarding.
    func testAnUnpairedAppOpensNothing() {
        XCTAssertFalse(shouldPresent(paired: false))
    }

    /// A backlog behaves the same as a single decision: the app opens the one
    /// it was handed, not one sheet per waiting item.
    func testABacklogMayOfferAReview() {
        XCTAssertTrue(shouldPresent(pendingCount: 12))
    }

    func testNewReviewOpensAfterDismissingAnEarlierReview() {
        var offers = PrivacyApprovalOffers()
        offers.offered.insert("approval-first")
        XCTAssertEqual(offers.next(in: [summary("approval-first"), summary("approval-next")])?.id, "approval-next")
        XCTAssertNil(offers.next(in: [summary("approval-first")]))
    }

    func testReturningToAppOffersAnUndecidedReviewAgain() {
        var offers = PrivacyApprovalOffers()
        offers.offered.insert("approval-first")
        XCTAssertNil(offers.next(in: [summary("approval-first")]))
        offers.beginForeground()
        XCTAssertEqual(offers.next(in: [summary("approval-first")])?.id, "approval-first")
    }

    func testResolvedReviewsAreNeverSelected() {
        let offers = PrivacyApprovalOffers()
        XCTAssertNil(offers.next(in: [summary("approval-old", status: .approved)]))
    }

    private func summary(_ id: String, status: PrivacyApprovalStatus = .pending) -> PrivacyApprovalSummary {
        PrivacyApprovalSummary(
            id: id,
            taskId: "task-example",
            workflowId: "workflow-example",
            conversationId: "conversation-example",
            workflowName: "Example review",
            status: status,
            createdAt: 100,
            expiresAt: 200,
            resolvedAt: nil
        )
    }

    func testSignalReadyAndAnswerChangesRefreshWithoutWaitingForAPush() {
        var parser = PrivacyApprovalSignalParser()
        for frame in ["event: ready\ndata: {}\n\n", "event: changed\ndata: {\"topic\":\"answers\"}\n\n"] {
            let refreshes = frame.components(separatedBy: "\n").filter { parser.consume(line: $0) }
            XCTAssertEqual(refreshes.count, 1)
        }
    }

    func testUnrelatedHeartbeatsAndMalformedSignalsDoNotOpenReviews() {
        var parser = PrivacyApprovalSignalParser()
        for frame in [
            "event: beat\ndata: {}\n\n",
            "event: changed\ndata: {\"topic\":\"devices\"}\n\n",
            "event: changed\ndata: invalid\n\n",
        ] {
            XCTAssertFalse(frame.components(separatedBy: "\n").contains { parser.consume(line: $0) })
        }
    }

    func testSettingsHandoffCannotOverrideNewNavigationOrPairing() throws {
        let pairing = try Pairing(
            url: XCTUnwrap(URL(string: "https://gateway.example.com")),
            token: "omn_example",
            accountId: "account-example",
            deviceId: "phone-example",
            gatewayName: "Example gateway"
        )
        let handoff = PrivacyApprovalHandoff(approvalId: "approval-example", pairing: pairing, navigationRevision: 1)
        XCTAssertTrue(handoff.isCurrent(pairing: pairing, navigationRevision: 1, capturePending: false))
        XCTAssertFalse(handoff.isCurrent(pairing: pairing, navigationRevision: 2, capturePending: false))
        XCTAssertFalse(handoff.isCurrent(pairing: nil, navigationRevision: 1, capturePending: false))
        XCTAssertFalse(handoff.isCurrent(pairing: pairing, navigationRevision: 1, capturePending: true))
    }

    func testRawByteSignalsEmitImmediatelyAtFrameBoundaryWithCRLF() throws {
        var parser = PrivacyApprovalSignalParser()
        let frame = "event: changed\r\ndata: {\"topic\":\"answers\"}\r\n\r\n"
        let bytes = Array(frame.utf8)
        for byte in bytes.dropLast() {
            XCTAssertFalse(parser.consume(byte: byte))
        }
        XCTAssertTrue(try parser.consume(byte: XCTUnwrap(bytes.last)))
    }

    func testReturningToVisibleReviewDoesNotReopenItAfterDismissal() {
        var offers = PrivacyApprovalOffers()
        offers.beginForeground(visibleApprovalId: "approval-visible")
        XCTAssertNil(offers.next(in: [summary("approval-visible")]))
        XCTAssertEqual(offers.next(in: [summary("approval-visible"), summary("approval-new")])?.id, "approval-new")
    }

    func testInvalidationDuringAReadAlwaysGetsOneFreshFollowup() throws {
        var discovery = PrivacyApprovalDiscovery()
        let first = try XCTUnwrap(discovery.request())
        XCTAssertNil(discovery.request())
        XCTAssertNil(discovery.request())
        XCTAssertTrue(try XCTUnwrap(discovery.finish(first)))
        let followup = try XCTUnwrap(discovery.request())
        XCTAssertFalse(try XCTUnwrap(discovery.finish(followup)))
    }

    func testCancelledReadCannotReleaseOrRerunAReplacementLookup() throws {
        var discovery = PrivacyApprovalDiscovery()
        let old = try XCTUnwrap(discovery.request())
        XCTAssertNil(discovery.request())
        discovery.cancel()
        let replacement = try XCTUnwrap(discovery.request())
        XCTAssertNil(discovery.finish(old))
        XCTAssertTrue(discovery.inFlight)
        XCTAssertFalse(try XCTUnwrap(discovery.finish(replacement)))
    }

    func testMalformedUTF8DropsItsSignalFrameAndRecoversForTheNextOne() {
        var parser = PrivacyApprovalSignalParser()
        let invalid = Array("event: ready\ndata: ".utf8) + [UInt8(255)] + Array("\n\n".utf8)
        XCTAssertFalse(invalid.contains { parser.consume(byte: $0) })
        XCTAssertTrue(Array("event: ready\ndata: {}\n\n".utf8).contains { parser.consume(byte: $0) })
    }
}
