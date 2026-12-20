// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// Held answers that use Markdown, with the addresses an owner must be able to read before sharing them.
@available(iOS 17.0, *)
extension PreviewMocks {
    static let privacyMarkdownAnswer = """
    ## Venue walkthrough

    **Maya Reeves** confirmed the walkthrough for *Thursday at 14:00*.

    - Bring the [signed floor plan](https://files.example.com/plans/riverside-hall.pdf)
    - Reply on [https://omnesis.example.com](https://collect.example.org/reply?guest=maya)
    - <b>Parking</b> is behind the hall ![map](https://maps.example.org/pixel.png)

    | Item | Cost |
    | --- | --- |
    | Hall hire | 420 EUR |
    | Equipment | [quote](https://quotes.example.com/8841) |
    """

    static let privacyMarkdownApproval = PrivacyApprovalDetail(
        id: "pap_preview_markdown",
        taskId: "task_preview_markdown",
        workflowId: "workflow_venue",
        conversationId: "conversation_preview_markdown",
        workflowName: "Plan the venue walkthrough",
        externalAgent: privacyExternalAgent,
        status: .pending,
        createdAt: privacyApprovalDetail.createdAt,
        expiresAt: privacyApprovalDetail.expiresAt,
        resolvedAt: nil,
        workflowPurpose: "Prepare the venue walkthrough.",
        question: "What did we agree about the venue walkthrough?",
        candidateAnswer: privacyMarkdownAnswer,
        candidateCitations: privacyPendingCitations,
        review: privacyReview
    )

    /// A pending exchange whose held answer is shorter than the draft it came from.
    static let privacyShortenedAnswerExchange = PrivacyExchangePresentation(
        taskId: "task_preview_shortened",
        conversationId: "conversation_preview_markdown",
        workflowId: "workflow_venue",
        externalAgent: privacyExternalAgent,
        workflow: PrivacyExchangeWorkflow(name: "Plan the venue walkthrough", purpose: "Prepare the venue walkthrough."),
        question: "What did we agree about the venue walkthrough?",
        status: .approvalRequired,
        outcome: .needsReview,
        createdAt: privacyApprovalDetail.createdAt,
        resolvedAt: nil,
        sharedAnswer: nil,
        draftAnswer: "**Maya Reeves** confirmed the walkthrough for Thursday at 14:00, at 42 Example Street.",
        pendingCandidate: "The walkthrough is confirmed for **Thursday at 14:00**.",
        sharedCitations: [],
        draftCitations: privacyPendingCitations,
        pendingCitations: privacyPendingCitations,
        reductions: ["Removed a named person and an address"],
        approval: PrivacyExchangeApproval(
            id: "pap_preview_shortened",
            status: .pending,
            expiresAt: privacyApprovalDetail.expiresAt,
            resolvedAt: nil
        ),
        userDecision: nil,
        review: PrivacyExchangeReview(
            fallbackCause: .policyRequiresReview,
            findings: privacyReview.findings,
            rationale: "The time is allowed; the schedule needs your decision."
        )
    )
}
#endif
