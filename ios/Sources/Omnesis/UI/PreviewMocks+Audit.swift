// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// Invented fixtures for the Audit timeline's watch rows: one of each kind of
/// thing an agent does with a watch, or Omnesis does for it, interleaved in
/// time with the Answer and Direct fixtures.
extension PreviewMocks {
    static let auditClaudeAgent = PrivacyExternalAgent(
        displayName: "Claude Code",
        narrativeName: "Claude Code",
        connectionName: "Studio laptop",
        source: .principal,
        clientName: "claude-code",
        deviceKind: "agent"
    )

    static let auditOpenClawAgent = PrivacyExternalAgent(
        displayName: "Atlas",
        narrativeName: "Atlas",
        integrationSlug: "openclaw",
        connectionName: "Studio desktop",
        source: .principal,
        clientName: "openclaw",
        deviceKind: "agent"
    )

    static let auditInvoiceWatch = WatchActivityWatch(
        watchId: "watch-invoices",
        condition: "A new invoice from Studio Northstar arrives",
        label: "Studio Northstar invoices"
    )

    static let auditMarathonWatch = WatchActivityWatch(
        watchId: "watch-marathon",
        condition: "The marathon entry form changes"
    )

    static let auditFiring = WatchActivityFiring(
        watchId: "watch-invoices",
        firingId: "firing-0001",
        subscriptionId: "subscription-invoices"
    )

    /// Newest first, as the gateway returns them.
    static let auditWatchActivity: [WatchAgentActivity] = [
        WatchAgentActivity(
            id: "decision-0001",
            at: 1_786_852_260_000,
            connection: WatchActivityConnection(grantId: "grant-claude", externalAgent: auditClaudeAgent),
            watch: auditMarathonWatch,
            detail: .instructionDecision(decision: "instructions_approved")
        ),
        WatchAgentActivity(
            id: "delivery-0001",
            at: 1_786_852_240_000,
            connection: WatchActivityConnection(grantId: "grant-claude", externalAgent: auditClaudeAgent),
            watch: auditInvoiceWatch,
            detail: .delivery(
                channel: "stream",
                deliveryKind: "event",
                status: "delivered",
                attempts: 1,
                lastError: nil,
                webhookHost: nil,
                firing: auditFiring
            )
        ),
        WatchAgentActivity(
            id: "delivery-0002",
            at: 1_786_852_150_000,
            connection: WatchActivityConnection(grantId: "grant-atlas", externalAgent: auditOpenClawAgent),
            watch: auditInvoiceWatch,
            detail: .delivery(
                channel: "webhook",
                deliveryKind: "event",
                status: "abandoned",
                attempts: 5,
                lastError: "HTTP 503",
                webhookHost: "hooks.example.com",
                firing: auditFiring
            )
        ),
        WatchAgentActivity(
            id: "call-0001",
            at: 1_786_852_100_000,
            connection: WatchActivityConnection(grantId: "grant-claude", externalAgent: auditClaudeAgent),
            watch: auditInvoiceWatch,
            detail: .call(
                method: "create_watch",
                outcome: "ok",
                subject: WatchActivityCallSubject(watchId: "watch-invoices"),
                webhookHost: nil
            )
        ),
        WatchAgentActivity(
            id: "call-0002",
            at: 1_786_765_900_000,
            connection: WatchActivityConnection(grantId: "grant-claude", externalAgent: auditClaudeAgent),
            watch: nil,
            detail: .call(method: "get_watch_ticket", outcome: "ok", subject: nil, webhookHost: nil)
        ),
        WatchAgentActivity(
            id: "unsent-0001",
            at: 1_786_765_880_000,
            connection: WatchActivityConnection(grantId: "grant-atlas", externalAgent: auditOpenClawAgent),
            watch: auditMarathonWatch,
            detail: .unsent(firing: WatchActivityFiring(
                watchId: "watch-marathon",
                firingId: "firing-0002",
                subscriptionId: nil
            ))
        ),
        WatchAgentActivity(
            id: "outcome-0001",
            at: 1_786_765_870_000,
            connection: WatchActivityConnection(grantId: "grant-atlas", externalAgent: auditOpenClawAgent),
            watch: auditMarathonWatch,
            detail: .outcome(
                outcome: "followed_up",
                reason: "unhandled",
                firing: WatchActivityFiring(watchId: "watch-marathon", firingId: "firing-0002", subscriptionId: nil)
            )
        ),
        WatchAgentActivity(
            id: "call-0003",
            at: 1_786_765_850_000,
            connection: WatchActivityConnection(grantId: "grant-atlas", externalAgent: auditOpenClawAgent),
            watch: auditMarathonWatch,
            detail: .call(
                method: "update_watch",
                outcome: "refused",
                subject: WatchActivityCallSubject(watchId: "watch-marathon", paused: true),
                webhookHost: nil
            )
        ),
    ]

    /// A watch request the owner declined, as the review ledger lists it.
    static let subscriptionApprovalDeclined = PrivacySubscriptionApprovalSummary(
        id: "subscription-approval-weekly",
        subscriptionId: "subscription-weekly",
        workflowHandle: "workflow-weekly",
        integration: auditOpenClawAgent,
        status: "denied",
        interpretedCondition: PrivacyInterpretedCondition(
            summary: "A weekly Q4 budget review summary is shared"
        ),
        revisionId: "subscription-revision-weekly-002",
        revision: 2,
        createdAt: 1_786_852_200_000,
        expiresAt: 1_787_457_000_000,
        resolvedAt: 1_786_852_230_000,
        resolvedBy: .owner
    )
}
#endif
