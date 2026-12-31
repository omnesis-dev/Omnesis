// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

final class DesktopWatchRequestCopyTests: XCTestCase {
    private func detail(
        status: String = "pending", revision: Int = 1, resolvedBy: PrivacySubscriptionResolver? = nil,
        pushDetail: String = "existence", task: PrivacyWatchTaskDestination? = nil, review: PrivacyReviewRecord? = nil
    )
        -> PrivacySubscriptionApprovalDetail {
        PrivacySubscriptionApprovalDetail(
            id: "w1", subscriptionId: "s1", workflowHandle: "invoices",
            integration: PrivacyExternalAgent(displayName: "Invented assistant", integrationSlug: nil, source: .token),
            status: status, interpretedCondition: PrivacyInterpretedCondition(summary: "A new invoice arrives", pushDetail: pushDetail),
            interpretation: PrivacyInterpretedCondition(summary: "A new invoice arrives"),
            workflowId: "wf1", integrationDeviceId: nil, integrationDevice: nil,
            workflow: PrivacySubscriptionWorkflow(id: "wf1", name: "Invoices", purpose: "Keep the Q4 budget review current."),
            revisionId: "r", revision: revision, createdAt: 1000, expiresAt: 2000, resolvedAt: status == "pending" ? nil : 1500,
            condition: PrivacySubscriptionCondition(description: "An invoice"),
            reaction: PrivacySubscriptionReaction(instruction: "Summarise it."),
            categories: [], policyRevision: "p7", privacyReview: review, resolvedBy: resolvedBy, deliverTo: task
        )
    }

    private func task(awaitingOwner: Bool) -> PrivacyWatchTaskDestination {
        PrivacyWatchTaskDestination(
            watchId: "s1",
            triggerId: "trig_1",
            awaitingOwner: awaitingOwner,
            askGrantId: nil,
            askConnectionName: nil
        )
    }

    func testWatchEstimateDistinguishesAnUpperBoundFromExpectedMatches() {
        let estimate = PrivacyWatchFiringEstimate(
            watchId: "w1", perDay: 3, basis: "nominations", unavailableRevisions: 2, shortWindowDays: 1, requiresOwnerApproval: true
        )
        let text = DesktopWatchRequestCopy.estimate(estimate, pending: true)
        XCTAssertTrue(text.contains("Up to 3 matches"))
        XCTAssertTrue(text.contains("Some past items"))
        XCTAssertTrue(text.contains("only a short time"))
        XCTAssertTrue(text.contains("You need to approve"))
        let rare = PrivacyWatchFiringEstimate(watchId: "w1", perDay: 0.01, basis: "firings", requiresOwnerApproval: false)
        XCTAssertTrue(DesktopWatchRequestCopy.estimate(rare, pending: true).contains("rarely"))
    }

    func testAWaitingRequestAsksAndNamesItsRevision() {
        XCTAssertEqual(DesktopWatchRequestCopy.title(detail(), reviewed: false), "Approve this watch?")
        XCTAssertEqual(DesktopWatchRequestCopy.title(detail(revision: 3), reviewed: false), "Approve watch revision 3?")
        XCTAssertEqual(DesktopWatchRequestCopy.subtitle(detail()), "Invented assistant wants a watch on your private library.")
    }

    func testACheckThatReachedNoAnswerWaitsForTheOwner() {
        func status(_ cause: PrivacyReviewFallbackCause?) -> String {
            let review = PrivacyReviewRecord(
                recipeVersion: "v1", provider: nil, model: nil, confidence: 0.4, policyRevision: "p7",
                findings: [], rationale: "", fallbackCause: cause
            )
            return DesktopWatchRequestCopy.status(detail(review: review), reviewed: true).1
        }
        XCTAssertEqual(status(nil), "Your privacy policy asks you")
        XCTAssertEqual(status(.lowConfidence), "Waiting for you")
        XCTAssertEqual(status(.requestFailed), "Waiting for you")
    }

    func testADecidedRequestIsTitledByWhoDecidedIt() {
        XCTAssertEqual(DesktopWatchRequestCopy.title(detail(status: "approved", resolvedBy: .owner), reviewed: false), "You approved")
        XCTAssertEqual(
            DesktopWatchRequestCopy.title(detail(status: "approved", resolvedBy: .policy), reviewed: true),
            "Allowed by your privacy policy"
        )
        XCTAssertEqual(
            DesktopWatchRequestCopy.title(detail(status: "denied", resolvedBy: .policy), reviewed: true),
            "Refused by your privacy policy"
        )
        XCTAssertEqual(DesktopWatchRequestCopy.title(detail(status: "expired"), reviewed: false), "Expired without a decision")
        XCTAssertEqual(
            DesktopWatchRequestCopy.subtitle(detail(status: "denied")),
            "Invented assistant asked for a watch on your private library."
        )
    }

    func testTheApproveButtonNamesThePasskeyAndTheTask() {
        XCTAssertEqual(DesktopWatchRequestCopy.approveTitle(confirmsTask: true, stepUpRequired: true), "Approve with Passkey")
        XCTAssertEqual(DesktopWatchRequestCopy.approveTitle(confirmsTask: true, stepUpRequired: false), "Approve Watch and Task")
        XCTAssertEqual(DesktopWatchRequestCopy.approveTitle(confirmsTask: false, stepUpRequired: false), "Approve Watch")
    }

    func testTheTaskSaysWhetherItIsConfirmed() {
        XCTAssertEqual(DesktopWatchRequestCopy.task(task(awaitingOwner: false), requestPending: true, confirmsTask: false)[1], "Confirmed.")
        XCTAssertEqual(
            DesktopWatchRequestCopy.task(task(awaitingOwner: true), requestPending: true, confirmsTask: true)[1],
            "Approving the watch confirms the task. Until then it receives nothing."
        )
        XCTAssertEqual(
            DesktopWatchRequestCopy.task(task(awaitingOwner: true), requestPending: false, confirmsTask: false)[1],
            "Not confirmed yet: it receives nothing until you confirm it on the watch."
        )
        XCTAssertTrue(DesktopWatchRequestCopy.task(task(awaitingOwner: true), requestPending: false, confirmsTask: false)[2]
            .contains("this watch’s connection"))
    }

    func testTheRecordListsTheRequestFacts() {
        let pending = DesktopWatchRequestCopy.facts(detail(pushDetail: "")).map(\.label)
        XCTAssertEqual(pending, ["Workflow handle", "Revision", "Push detail", "Expires", "Policy revision"])
        XCTAssertEqual(DesktopWatchRequestCopy.facts(detail(pushDetail: ""))[2].value, "existence")
        let decided = DesktopWatchRequestCopy.facts(detail(status: "approved")).map(\.label)
        XCTAssertEqual(decided, ["Workflow handle", "Revision", "Push detail", "Request expiry", "Decided", "Policy revision"])
    }

    @MainActor
    func testAnApprovedRequestWhoseTaskStillWaitsSaysSo() {
        XCTAssertTrue(DesktopWatchRequestModel(detail: detail(status: "approved", task: task(awaitingOwner: true))).taskStillWaiting)
        XCTAssertFalse(DesktopWatchRequestModel(detail: detail(status: "approved", task: task(awaitingOwner: false))).taskStillWaiting)
        XCTAssertFalse(DesktopWatchRequestModel(detail: detail(task: task(awaitingOwner: true))).taskStillWaiting)
    }
}
