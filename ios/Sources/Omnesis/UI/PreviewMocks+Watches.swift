// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// Invented fixtures for the Watches list's decisions and compiles: two watch
/// requests waiting for the owner, a watch whose request waits, and a request
/// still compiling.
@available(iOS 17.0, *)
extension PreviewMocks {
    /// A second request from the same agent, so the list shows that every
    /// pending request appears rather than only the newest.
    static let watchRequestParcel = PrivacySubscriptionApprovalSummary(
        id: "subscription-approval-parcel",
        subscriptionId: "subscription-parcel",
        workflowHandle: "workflow-parcel",
        integration: privacyExternalAgent,
        status: "pending",
        interpretedCondition: PrivacyInterpretedCondition(
            summary: "A parcel from Riverside Estate is marked delivered"
        ),
        revisionId: "subscription-revision-parcel-001",
        revision: 1,
        createdAt: 1_899_999_400_000,
        expiresAt: 1_901_209_600_000,
        resolvedAt: nil
    )

    /// The watch the first request would approve, as the runtime lists it
    /// while it waits: compiled, evaluating, and reaching nobody yet.
    static let pendingWatch = WatchRecord(
        id: "w-northstar",
        name: "northstar-decision",
        status: "active",
        firings: 0,
        note: nil,
        request: "Tell me when a Studio Northstar update asks me to decide something.",
        delivery: "agent-wake",
        disclosure: WatchDisclosure(
            authoredBy: "integration",
            subscriptionId: subscriptionApproval.subscriptionId,
            status: "pending_approval",
            integrationName: "Atlas"
        )
    )

    static let compilingWatchRequest = WatchAgentRequest(
        id: "request-sunset",
        watchId: "w-sunset",
        status: "compiling",
        condition: "Tell me when Maya Reeves shares new photos from the trip.",
        label: nil,
        externalAgent: auditClaudeAgent,
        startedAt: 1_900_000_000_000 - 47000
    )

    /// A request the compiler refused, from earlier the same day.
    static let notCompiledWatchRequest = WatchAgentRequest(
        id: "run-refused-example",
        status: "refused",
        condition: "Tell me when the weather at Riverside Estate turns stormy.",
        label: nil,
        externalAgent: auditClaudeAgent,
        startedAt: 1_900_000_000_000 - 3_600_000,
        finishedAt: 1_900_000_000_000 - 3_540_000,
        whyNotCompiled: ["Nothing on this install publishes weather, so the watch could never fire."]
    )

    /// A request whose compile failed without saying why.
    static let failedWatchRequest = WatchAgentRequest(
        id: "run-failed-example",
        status: "failed",
        condition: "Tell me when a Stellar Sound invoice is overdue.",
        label: nil,
        externalAgent: privacyExternalAgent,
        startedAt: 1_900_000_000_000 - 7_200_000,
        finishedAt: 1_900_000_000_000 - 7_100_000
    )

    static let watchNotCompiledRoute = WatchCompilingRoute(notCompiledWatchRequest)

    /// The moment the compiling fixture is rendered at.
    static let watchCompilingNow = Date(timeIntervalSince1970: 1_900_000_000)

    static let watchesSectionsWithDecisions = watchesListSections(
        watches: watches.filter { $0.id != watchWithInstructionChange.id }
            + [pendingWatch, watchWithInstructionChange],
        pendingApprovals: [subscriptionApproval, watchRequestParcel],
        requests: [compilingWatchRequest, notCompiledWatchRequest, failedWatchRequest]
    )

    static let watchCompilingRoute = WatchCompilingRoute(compilingWatchRequest)

    /// A watch request the owner already approved, as the approval screen
    /// reads it when a notification is tapped after the decision.
    static let subscriptionApprovalOwnerApprovedDetail: PrivacySubscriptionApprovalDetail = {
        let base = subscriptionApprovalDetail
        return PrivacySubscriptionApprovalDetail(
            id: base.id,
            subscriptionId: base.subscriptionId,
            workflowHandle: base.workflowHandle,
            integration: base.integration,
            status: "approved",
            interpretedCondition: base.interpretedCondition,
            interpretation: base.interpretation,
            workflowId: base.workflowId,
            integrationDeviceId: base.integrationDeviceId,
            integrationDevice: base.integrationDevice,
            connection: base.connection,
            workflow: base.workflow,
            revisionId: base.revisionId,
            revision: base.revision,
            createdAt: base.createdAt,
            expiresAt: base.expiresAt,
            resolvedAt: base.createdAt + 120_000,
            condition: base.condition,
            reaction: base.reaction,
            categories: base.categories,
            policyRevision: base.policyRevision,
            resolvedBy: .owner
        )
    }()

    static let watchCompileTranscript = WatchCompileTranscript(entries: [
        WatchCompileEntry(
            seq: 1,
            at: 1_900_000_000_000 - 46000,
            kind: "request",
            text: "Tell me when Maya Reeves shares new photos from the trip."
        ),
        WatchCompileEntry(
            seq: 2,
            at: 1_900_000_000_000 - 40000,
            kind: "thinking",
            text: "Photos arrive as messages with attachments. I should match the sender and an image attachment."
        ),
        WatchCompileEntry(
            seq: 3,
            at: 1_900_000_000_000 - 31000,
            kind: "tool_call",
            text: "search_documents: from Maya Reeves with attachments, last 30 days"
        ),
        WatchCompileEntry(
            seq: 4,
            at: 1_900_000_000_000 - 30000,
            kind: "tool_result",
            text: "12 messages, 5 with image attachments"
        ),
        WatchCompileEntry(
            seq: 5,
            at: 1_900_000_000_000 - 12000,
            kind: "reply",
            text: "Drafting a watch on new messages from Maya Reeves that carry an image."
        ),
    ])
}
#endif
