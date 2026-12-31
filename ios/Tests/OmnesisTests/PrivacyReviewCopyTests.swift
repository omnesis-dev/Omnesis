// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the operator is told about a held answer: why Omnesis paused, which
/// findings are meaningful enough to show, and how a category reads as a chip.
final class PrivacyReviewCopyTests: XCTestCase {
    func testPauseCopyDistinguishesAnUnavailableCheckFromAPolicyHold() {
        let unavailable = privacyPauseCopy(fallbackCause: .requestFailed, rationale: "ignored")
        XCTAssertEqual(unavailable.title, "Automatic privacy check unavailable")

        let hardStop = privacyPauseCopy(fallbackCause: .hardStop, rationale: "ignored")
        XCTAssertEqual(hardStop.title, "This answer cannot be shared")

        let held = privacyPauseCopy(fallbackCause: .policyRequiresReview, rationale: "Exact address.")
        XCTAssertEqual(held.title, "Your privacy policy asks you to decide")
        XCTAssertEqual(held.message, "Exact address.")

        let blank = privacyPauseCopy(fallbackCause: nil, rationale: "   ")
        XCTAssertEqual(blank.message, "Nothing will be shared unless you approve this exact answer.")
    }

    /// Whose sentence the pause message is decides how the card shows it: the
    /// reviewer's own words are quoted, copy Omnesis wrote is not.
    func testPauseCopyMarksTheReviewersOwnWords() {
        let held = privacyPauseCopy(fallbackCause: .policyRequiresReview, rationale: "Exact address.")
        XCTAssertTrue(held.quotesTheReviewer)

        let hardStop = privacyPauseCopy(fallbackCause: .hardStop, rationale: "Exact address.")
        XCTAssertFalse(hardStop.quotesTheReviewer)

        let unavailable = privacyPauseCopy(fallbackCause: .requestFailed, rationale: "Exact address.")
        XCTAssertFalse(unavailable.quotesTheReviewer)

        let blank = privacyPauseCopy(fallbackCause: nil, rationale: "   ")
        XCTAssertFalse(blank.quotesTheReviewer)
    }

    /// Findings from a check that never ran mean nothing, so they are dropped.
    func testFindingsAreSuppressedWhenTheCheckCouldNotRun() {
        let findings = [finding(category: "schedule", disposition: .approval)]
        XCTAssertTrue(
            privacyReviewFindings(fallbackCause: .notConfigured, findings: findings).isEmpty
        )
        XCTAssertEqual(
            privacyReviewFindings(fallbackCause: .policyRequiresReview, findings: findings).count,
            1
        )
        XCTAssertEqual(privacyReviewFindings(fallbackCause: .hardStop, findings: findings).count, 1)
    }

    /// The gateway's full cause list decodes, and only the three causes that
    /// mean the check never ran suppress its findings — the same three the
    /// portal and Android use, so no surface hides what the others show.
    func testEveryReviewerFallbackCauseDecodesAndOnlyThreeSuppressFindings() {
        let decoded = [
            "not_configured", "request_failed", "context_window_exceeded", "output_truncated",
            "invalid_output", "low_confidence", "policy_requires_review", "hard_stop",
        ].map { raw -> PrivacyReviewFallbackCause in
            let data = Data("\"\(raw)\"".utf8)
            return (try? JSONDecoder().decode(PrivacyReviewFallbackCause.self, from: data))
                ?? .unknown
        }
        XCTAssertFalse(decoded.contains(.unknown), "every gateway cause has a case of its own")

        let suppressing = decoded.filter { privacyReviewUnavailable($0) }
        XCTAssertEqual(
            suppressing,
            [.notConfigured, .requestFailed, .invalidOutput]
        )
    }

    /// A cause invented by a newer gateway reads as an ordinary hold, findings
    /// intact — the answer is held either way, and hiding what the check found
    /// would tell the operator less than every other surface does.
    func testAnUnrecognisedCauseKeepsTheFindingsAndThePolicyWording() {
        let unknown = (try? JSONDecoder().decode(
            PrivacyReviewFallbackCause.self,
            from: Data("\"a_cause_from_the_future\"".utf8)
        ))
        XCTAssertEqual(unknown, .unknown)
        XCTAssertFalse(privacyReviewUnavailable(.unknown))

        let findings = [finding(category: "schedule", disposition: .approval)]
        XCTAssertEqual(
            privacyReviewFindings(fallbackCause: .unknown, findings: findings).count,
            1
        )
        XCTAssertEqual(
            privacyPauseCopy(fallbackCause: .unknown, rationale: "Exact address.").title,
            "Your privacy policy asks you to decide"
        )
        XCTAssertEqual(
            privacyPauseCopy(fallbackCause: .contextWindowExceeded, rationale: "Reviewer ran long.")
                .message,
            "Reviewer ran long."
        )
    }

    /// A check that ran but was not sure still found something: the owner sees
    /// its findings and its own words, under a title that says so.
    func testAnUnsureCheckKeepsItsFindingsAndSaysItWasNotSure() {
        let findings = [finding(category: "schedule", disposition: .allow)]
        XCTAssertEqual(
            privacyReviewFindings(fallbackCause: .lowConfidence, findings: findings).count,
            1
        )
        let copy = privacyPauseCopy(fallbackCause: .lowConfidence, rationale: "A date is unclear.")
        XCTAssertEqual(copy.title, "The privacy check was not sure")
        XCTAssertEqual(copy.message, "A date is unclear.")
        XCTAssertTrue(copy.quotesTheReviewer)
        XCTAssertEqual(
            privacyPauseCopy(fallbackCause: .outputTruncated, rationale: "It ran long.").title,
            "Automatic privacy check unavailable"
        )
    }

    /// A request that cannot wait for approval names the check's own trouble,
    /// instead of saying that the check recommended approval.
    func testARefusalWithoutApprovalSaysWhenTheCheckItselfWasTheTrouble() {
        for cause in [PrivacyReviewFallbackCause.requestFailed, .outputTruncated] {
            XCTAssertEqual(
                privacyExchangeDecisionCopy(refusedExchange(cause)),
                "Omnesis could not verify this automatically. Nothing was shared."
            )
        }
        XCTAssertTrue(
            privacyExchangeDecisionCopy(refusedExchange(.lowConfidence))
                .hasPrefix("The privacy check was not sure enough")
        )
    }

    /// A check that was not sure did its work, so it is never drawn as one
    /// that failed. One that broke is.
    func testAnUnsureCheckIsNotAFailedCheck() {
        XCTAssertFalse(privacyReviewFailed(refusedExchange(.lowConfidence)))
        XCTAssertFalse(privacyReviewFailed(refusedExchange(.policyRequiresReview)))
        for cause in [
            PrivacyReviewFallbackCause.notConfigured, .requestFailed, .invalidOutput, .contextWindowExceeded, .outputTruncated,
        ] {
            XCTAssertTrue(privacyReviewFailed(refusedExchange(cause)), "\(cause)")
        }
    }

    private func refusedExchange(_ cause: PrivacyReviewFallbackCause) -> PrivacyExchangePresentation {
        PrivacyExchangePresentation(
            taskId: "task-1",
            conversationId: "conversation-1",
            workflowId: "workflow-1",
            externalAgent: PrivacyExternalAgent(displayName: "Atlas (openclaw)", source: .token),
            workflow: PrivacyExchangeWorkflow(name: "Prepare itinerary", purpose: "Compare routes"),
            question: "When is the user free?",
            status: .denied,
            outcome: .notShared,
            createdAt: 100,
            resolvedAt: 110,
            sharedAnswer: nil,
            draftAnswer: nil,
            pendingCandidate: nil,
            reductions: [],
            approval: nil,
            userDecision: nil,
            denialReason: .approvalNotAvailable,
            review: PrivacyExchangeReview(
                fallbackCause: cause,
                findings: [],
                rationale: "An invented rationale."
            ),
            failure: nil
        )
    }

    func testFindingLabelsAreHumanDeduplicatedAndCapped() {
        let labels = privacyFindingLabels(
            [
                finding(category: "schedule", disposition: .approval),
                finding(category: "schedule", disposition: .approval),
                finding(category: "home_address", detailLevel: .exact, disposition: .approval),
                finding(category: "money", subject: .otherPerson, disposition: .deny),
                finding(category: "health", disposition: .deny),
                finding(category: "photos", disposition: .deny),
            ],
            limit: 4
        )

        XCTAssertEqual(labels, ["Schedule", "Exact home address", "Another person", "Health"])
    }

    private func finding(
        category: String,
        detailLevel: PrivacyDetailLevel = .summary,
        subject: PrivacyFindingSubject = .user,
        disposition: PrivacyFindingDisposition
    )
        -> PrivacyFinding {
        PrivacyFinding(
            category: category,
            detailLevel: detailLevel,
            subject: subject,
            disposition: disposition,
            description: "An invented finding."
        )
    }
}
