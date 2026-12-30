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
        XCTAssertNil(detail.firingEstimate)
        XCTAssertEqual(privacyWatchDecision(detail), .approved)
    }

    func testReplayRateAndPrivateSamplesReachOwnerApproval() throws {
        let detail = try decode(
            status: "pending",
            extra: #"""
            ,"firingEstimate":{"watchId":"watch-example","perDay":24,"basis":"firings",
            "samples":[{"seq":7,"docId":"doc-example","title":"Fictional depot update"}],"requiresOwnerApproval":true}
            """#
        )
        let estimate = try XCTUnwrap(detail.firingEstimate)
        XCTAssertEqual(estimate.perDay, 24)
        XCTAssertEqual(estimate.samples.first?.title, "Fictional depot update")
        XCTAssertTrue(estimate.explanation.contains("firings per day"))
        XCTAssertTrue(estimate.explanation.contains("Your confirmation is required"))
    }

    func testIncompleteReplayDoesNotReadAsZeroFirings() throws {
        let detail = try decode(
            status: "pending",
            extra: #"""
            ,"firingEstimate":{"watchId":"watch-example","perDay":null,"basis":"nominations","samples":[],
            "unavailableRevisions":2,"shortWindowDays":0.2,"requiresOwnerApproval":true}
            """#
        )
        let estimate = try XCTUnwrap(detail.firingEstimate)
        XCTAssertNil(estimate.perDay)
        XCTAssertTrue(estimate.explanation.contains("could not be estimated"))
        XCTAssertTrue(estimate.explanation.contains("2 historical document revisions"))
        XCTAssertTrue(estimate.explanation.contains("too short"))
        XCTAssertFalse(estimate.explanation.contains("0.0"))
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
        XCTAssertEqual(try decision("denied", resolvedBy: "operator"), .ownerDeclined)
        XCTAssertEqual(try decision("approved", reviewed: true), .approved)
        XCTAssertEqual(try decision("denied", reviewed: true), .notAllowed)
        XCTAssertEqual(try decision("pending"), .waiting)
        XCTAssertEqual(try decision("expired", reviewed: true), .expired)
    }

    /// A check that reached no answer is not a policy asking: the request
    /// waits for the owner, and says why.
    func testACheckThatReachedNoAnswerLeavesTheDecisionToTheOwner() throws {
        for (cause, sentence) in [
            ("not_configured", "The automatic privacy check could not complete, so it left the decision to you."),
            ("request_failed", "The automatic privacy check could not complete, so it left the decision to you."),
            ("invalid_output", "The automatic privacy check could not complete, so it left the decision to you."),
            ("low_confidence", "The privacy check was not sure enough to decide, so it left the decision to you."),
        ] {
            let review = Self.reviewJSON.replacingOccurrences(
                of: #""rationale""#, with: "\"fallbackCause\":\"\(cause)\",\"rationale\""
            )
            let detail = try decode(status: "pending", extra: #","privacyReview":"# + review)
            XCTAssertEqual(privacyWatchDecision(detail), .waiting, cause)
            XCTAssertEqual(privacyWatchCheckSentence(detail), sentence, cause)
        }
    }

    func testTheCheckSaysWhatThePolicyDecided() throws {
        func sentence(_ status: String, resolvedBy: String? = nil) throws -> String? {
            let decider = resolvedBy.map { ",\"resolvedBy\":\"\($0)\"" } ?? ""
            return try privacyWatchCheckSentence(decode(status: status, extra: #","privacyReview":"# + Self.reviewJSON + decider))
        }
        XCTAssertEqual(try sentence("pending"), "Your privacy policy asks you to decide.")
        XCTAssertEqual(try sentence("approved", resolvedBy: "policy"), "Your privacy policy allows this watch.")
        XCTAssertEqual(try sentence("denied", resolvedBy: "policy"), "Your privacy policy does not allow this watch.")
        XCTAssertEqual(try sentence("approved", resolvedBy: "owner"), "Your privacy policy asked you to decide.")
        XCTAssertNil(try privacyWatchCheckSentence(decode(status: "pending", extra: "")), "no check ran")
    }

    func testOnlyPendingWaitsAndAnUnknownStatusSaysSo() throws {
        for status in ["a-future-status", "", "active"] {
            let detail = try decode(status: status, extra: #","privacyReview":"# + Self.reviewJSON)
            XCTAssertEqual(privacyWatchDecision(detail), .unknown, status)
        }
        XCTAssertEqual(
            privacyWatchDecisionNote(.unknown),
            "This gateway reported a status this app can't read."
        )
        let known: [PrivacyWatchDecision] = [
            .policyAllowed, .policyAsked, .policyRefused, .ownerApproved, .ownerDeclined,
            .approved, .notAllowed, .waiting, .expired,
        ]
        for decision in known {
            XCTAssertNil(privacyWatchDecisionNote(decision), "\(decision)")
        }
    }

    func testALaterRevisionAsksToChangeAWatch() throws {
        let agent = try decode(extra: "").integration
        XCTAssertEqual(privacyWatchRequestTitle(integration: agent, revision: 1), "Stellar Assistant asked for a watch")
        XCTAssertEqual(
            privacyWatchRequestTitle(integration: agent, revision: 2),
            "Stellar Assistant asked to change a watch"
        )
    }

    func testApprovalServiceNamedInDetailAndAudit() throws {
        for status in ["approved", "denied"] {
            let decision: PrivacyWatchDecision = status == "approved" ? .hookApproved : .hookDenied
            let tone: AuditTimelineTone = status == "approved" ? .done : .kept
            let extra = #","resolvedBy":"hook""#
            let detail = try decode(status: status, extra: extra)
            let row = try summary(extra, status: status)
            XCTAssertEqual(detail.resolvedBy, .hook)
            XCTAssertEqual(row.resolvedBy, .hook)
            XCTAssertEqual(privacyWatchDecision(detail), decision)
            XCTAssertEqual(privacyWatchDecision(row), decision)
            XCTAssertEqual(watchApprovalDecidedSentence(detail), "Your approval service \(status) this watch request.")
            XCTAssertEqual(watchReviewStatus(row).label, "\(status.capitalized) by your approval service")
            XCTAssertEqual(watchReviewStatus(row).tone, tone)
        }
    }

    private func summary(_ extra: String, status: String = "pending") throws -> PrivacySubscriptionApprovalSummary {
        let json = """
        {"approvals":[{"id":"watch-approval","subscriptionId":"subscription-example",
        "workflowHandle":"workflow-example",
        "integration":{"displayName":"Fictional integration","source":"token"},
        "status":"\(status)","interpretedCondition":{"summary":"A fictional update",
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

    func testAListRowReadsItsOutcome() throws {
        let asked = try summary(#","reviewed":true"#)
        XCTAssertEqual(privacyWatchDecision(asked), .policyAsked)
        let row = PrivacySubscriptionApprovalSummary(
            id: "watch-approval",
            subscriptionId: "subscription-example",
            workflowHandle: "workflow-example",
            integration: asked.integration,
            status: "approved",
            interpretedCondition: asked.interpretedCondition,
            revisionId: "revision-example",
            revision: 1,
            createdAt: 100,
            expiresAt: 200,
            resolvedAt: 150
        )
        XCTAssertEqual(privacyWatchDecision(row), .approved)
        let unknown = PrivacySubscriptionApprovalSummary(
            id: row.id,
            subscriptionId: row.subscriptionId,
            workflowHandle: row.workflowHandle,
            integration: row.integration,
            status: "a-future-status",
            interpretedCondition: row.interpretedCondition,
            revisionId: row.revisionId,
            revision: 1,
            createdAt: 100,
            expiresAt: 200,
            resolvedAt: nil
        )
        XCTAssertEqual(privacyWatchDecision(unknown), .unknown)
    }

    func testEachDecisionReadsInWordsAndTone() {
        let expected: [(PrivacyWatchDecision, PrivacyOutcomeDisplay)] = [
            (.policyAllowed, PrivacyOutcomeDisplay(tone: .released, label: "Allowed by your privacy policy")),
            (.policyAsked, PrivacyOutcomeDisplay(tone: .review, label: "Your privacy policy asks you")),
            (.policyRefused, PrivacyOutcomeDisplay(tone: .kept, label: "Refused by your privacy policy")),
            (.ownerApproved, PrivacyOutcomeDisplay(tone: .released, label: "You approved")),
            (.ownerDeclined, PrivacyOutcomeDisplay(tone: .kept, label: "You declined")),
            (.approved, PrivacyOutcomeDisplay(tone: .released, label: "Approved")),
            (.notAllowed, PrivacyOutcomeDisplay(tone: .kept, label: "Not allowed")),
            (.waiting, PrivacyOutcomeDisplay(tone: .review, label: "Waiting for you")),
            (.expired, PrivacyOutcomeDisplay(tone: .waiting, label: "Expired without a decision")),
            (.unknown, PrivacyOutcomeDisplay(tone: .waiting, label: "Status not recognised")),
        ]
        for (decision, display) in expected {
            XCTAssertEqual(privacyWatchDecisionDisplay(decision), display, "\(decision)")
        }
    }
}
