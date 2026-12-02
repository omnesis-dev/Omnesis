// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A watch request's privacy check and its decider: decoded tolerantly from
/// gateways that predate them, and read as the outcome line its detail screen
/// states.
final class PrivacyWatchDecisionTests: XCTestCase {
    private static let reviewJSON = """
    {"recipeVersion":"privacy-review-v1",
    "provider":"example-provider","model":"example-reviewer","confidence":0.9,
    "policyRevision":"policy-example","policyFamilyId":"policy-work-safe",
    "policyFamilyName":"Work safe","findings":[{"category":"documents","detailLevel":"existence",
    "subject":"user","disposition":"allow","description":"Only that an invoice arrived leaves."}],
    "rationale":"Only the existence of an invoice leaves Omnesis."}
    """

    private func approvalJSON(status: String, extra: String) -> String {
        """
        {"approval":{"id":"approval-example","subscriptionId":"subscription-example",
        "workflowHandle":"workflow-example",
        "integration":{"displayName":"Stellar Assistant","source":"token"},"status":"\(status)",
        "interpretedCondition":{"summary":"A fictional invoice arrives","pushDetail":"existence"},
        "interpretation":{"summary":"A fictional invoice arrives","pushDetail":"existence"},
        "workflowId":"workflow-example","integrationDeviceId":null,"integrationDevice":null,
        "connection":{"grantId":"grant-example","name":"Stellar Assistant"},
        "workflow":{"id":"workflow-example","name":"Watch workflow","purpose":"Tell the connected app"},
        "revisionId":"revision-example","revision":1,"createdAt":100,"expiresAt":200,"resolvedAt":150,
        "condition":{"kind":"natural-language","description":"A fictional invoice arrives"},
        "reaction":{"kind":"agent-workflow","instruction":"Tell the connected app that it fired."},
        "categories":["documents"],"policyRevision":"policy-example"\(extra)}}
        """
    }

    private func decode(status: String = "approved", extra: String) throws -> PrivacySubscriptionApprovalDetail {
        try JSONDecoder().decode(
            PrivacySubscriptionApprovalEnvelope.self,
            from: Data(approvalJSON(status: status, extra: extra).utf8)
        ).approval
    }

    func testTheReviewAndDeciderDecode() throws {
        let detail = try decode(extra: #","resolvedBy":"policy","privacyReview":"# + Self.reviewJSON)
        XCTAssertEqual(detail.resolvedBy, .policy)
        XCTAssertEqual(detail.privacyReview?.findings.map(\.disposition), [.allow])
        XCTAssertEqual(detail.privacyReview?.reviewedPolicy?.name, "Work safe")
        XCTAssertEqual(privacyWatchDecision(detail), .policyAllowed)
    }

    func testAnOlderGatewayDecodesWithNeither() throws {
        let detail = try decode(extra: "")
        XCTAssertNil(detail.privacyReview)
        XCTAssertNil(detail.resolvedBy)
        XCTAssertEqual(privacyWatchDecision(detail), .ownerApproved)
    }

    func testNullsAndAnUnknownDeciderReadAsNone() throws {
        let nulls = try decode(extra: #","privacyReview":null,"resolvedBy":null"#)
        XCTAssertNil(nulls.privacyReview)
        XCTAssertNil(nulls.resolvedBy)

        let unknown = try decode(extra: #","resolvedBy":"a-future-decider""#)
        XCTAssertNil(unknown.resolvedBy)
    }

    func testEveryDeciderDecodes() throws {
        for (raw, expected) in [
            ("policy", PrivacySubscriptionResolver.policy),
            ("owner", .owner),
            ("operator", .operator),
        ] {
            XCTAssertEqual(try decode(extra: ",\"resolvedBy\":\"\(raw)\"").resolvedBy, expected, raw)
        }
    }

    func testTheDecisionFollowsStatusDeciderAndReview() throws {
        func decision(
            _ status: String,
            reviewed: Bool = false,
            resolvedBy: String? = nil
        ) throws
            -> PrivacyWatchDecision {
            var extra = reviewed ? #","privacyReview":"# + Self.reviewJSON : ""
            if let resolvedBy { extra += ",\"resolvedBy\":\"\(resolvedBy)\"" }
            return try privacyWatchDecision(decode(status: status, extra: extra))
        }
        XCTAssertEqual(try decision("approved", reviewed: true, resolvedBy: "policy"), .policyAllowed)
        XCTAssertEqual(try decision("pending", reviewed: true), .policyAsked)
        XCTAssertEqual(try decision("denied", reviewed: true, resolvedBy: "policy"), .policyRefused)
        XCTAssertEqual(try decision("approved", reviewed: true, resolvedBy: "owner"), .ownerApproved)
        XCTAssertEqual(try decision("approved", resolvedBy: "operator"), .ownerApproved)
        XCTAssertEqual(try decision("denied", resolvedBy: "owner"), .ownerDeclined)
        XCTAssertEqual(try decision("denied"), .ownerDeclined)
        XCTAssertEqual(try decision("pending"), .waiting)
        XCTAssertEqual(try decision("expired", reviewed: true), .expired)
    }

    private func summary(_ extra: String) throws -> PrivacySubscriptionApprovalSummary {
        let json = """
        {"approvals":[{"id":"watch-approval","subscriptionId":"subscription-example",
        "workflowHandle":"workflow-example",
        "integration":{"displayName":"Fictional integration","source":"token"},
        "status":"pending","interpretedCondition":{"summary":"A fictional update",
        "pushDetail":"existence"},"revisionId":"revision-example","revision":1,
        "createdAt":100,"expiresAt":200,"resolvedAt":null\(extra)}]}
        """
        return try XCTUnwrap(
            JSONDecoder().decode(PrivacySubscriptionApprovalsEnvelope.self, from: Data(json.utf8)).approvals.first
        )
    }

    func testAListRowCarriesTheDeciderAndWhetherItWasReviewed() throws {
        let legacy = try summary("")
        XCTAssertNil(legacy.resolvedBy)
        XCTAssertFalse(legacy.reviewed)
        XCTAssertEqual(privacyWatchDecision(legacy), .waiting)

        let reviewed = try summary(#","reviewed":true,"resolvedBy":null"#)
        XCTAssertTrue(reviewed.reviewed)
        XCTAssertEqual(privacyWatchDecision(reviewed), .policyAsked)

        let unknown = try summary(#","reviewed":false,"resolvedBy":"a-future-decider""#)
        XCTAssertNil(unknown.resolvedBy)
        XCTAssertFalse(unknown.reviewed)
    }

    func testEachDecisionReadsInWordsAndTone() {
        let expected: [(PrivacyWatchDecision, PrivacyOutcomeDisplay)] = [
            (.policyAllowed, PrivacyOutcomeDisplay(tone: .released, label: "Allowed by your privacy policy")),
            (.policyAsked, PrivacyOutcomeDisplay(tone: .review, label: "Your privacy policy asks you")),
            (.policyRefused, PrivacyOutcomeDisplay(tone: .kept, label: "Refused by your privacy policy")),
            (.ownerApproved, PrivacyOutcomeDisplay(tone: .released, label: "You approved")),
            (.ownerDeclined, PrivacyOutcomeDisplay(tone: .kept, label: "You declined")),
            (.waiting, PrivacyOutcomeDisplay(tone: .review, label: "Waiting for you")),
            (.expired, PrivacyOutcomeDisplay(tone: .waiting, label: "Expired without a decision")),
        ]
        for (decision, display) in expected {
            XCTAssertEqual(privacyWatchDecisionDisplay(decision), display, "\(decision)")
        }
    }
}
