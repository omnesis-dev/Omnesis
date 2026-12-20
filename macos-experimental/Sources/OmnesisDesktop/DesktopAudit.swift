// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// How one exchange ended, in a word or two, with its badge.
enum DesktopAuditOutcome {
    static func status(_ outcome: PrivacyExchangeOutcome) -> (DesktopStatusKind, String) {
        switch outcome {
        case .shared: (.ready, "Shared")
        case .sharedWithReductions: (.ready, "Shared, details removed")
        case .notShared: (.off, "Not shared")
        case .canceled: (.off, "Canceled")
        case .needsReview: (.attention, "Needs you")
        case .checking: (.working, "Checking")
        case .ready: (.working, "Approved, waiting")
        case .failed: (.failed, "Nothing shared")
        case .unknown: (.off, "Unknown")
        }
    }

    static func reason(_ reason: PrivacyExchangeDenialReason?) -> String? {
        switch reason {
        case .privacyPolicy?: "Your privacy policy kept it private."
        case .hardStop?: "It touched something that is never shared."
        case .userDenied?: "You declined it."
        case .expired?: "Nobody approved it in time."
        case .canceled?: "The assistant stopped waiting."
        case .approvalNotAvailable?: "It needed your approval, which this assistant can’t wait for."
        case .unknown?, nil: nil
        }
    }
}

/// One exchange: the question, how it ended and, when something left, exactly what.
struct DesktopAuditExchangeView: View {
    @Environment(DesktopStore.self) private var store
    let exchange: PrivacyExchangePresentation
    @State private var reviewing: PrivacyApprovalSummary?

    private var waitingApproval: PrivacyApprovalSummary? {
        guard exchange.outcome == .needsReview, let id = exchange.approval?.id else { return nil }
        return store.approvals.answers.first { $0.id == id }
    }

    var body: some View {
        let status = DesktopAuditOutcome.status(exchange.outcome)
        DesktopPage(title: exchange.externalAgent.displayName + " asked", width: DesktopDesignTokens.Layout.readingWidth) {
            Text(exchange.question).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("audit-question")
            DesktopStatusCard(
                kind: status.0,
                title: status.1,
                message: DesktopAuditOutcome.reason(exchange.denialReason)
                    ?? Date(timeIntervalSince1970: Double(exchange.sharedAt ?? exchange.createdAt) / 1000).formatted(date: .long, time: .shortened)
            ) {
                if let waitingApproval {
                    Button("Review") { reviewing = waitingApproval }.buttonStyle(DesktopButtonStyle(primary: true))
                }
            }
            if let answer = exchange.externallyVisibleAnswer {
                DesktopSection(title: "What it received") {
                    DesktopAnswerText(text: answer, showsDestinations: true).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
                        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
                        .accessibilityIdentifier("audit-shared-answer")
                }
            }
            DesktopReviewedUnderRow(familyId: exchange.review?.policyFamilyId, name: exchange.review?.policyFamilyName)
            if !exchange.reductions.isEmpty {
                DesktopSection(title: "Details removed") {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(exchange.reductions, id: \.self) { reduction in
                            Label(reduction, systemImage: "eye.slash").font(DesktopDesignTokens.Typography.body)
                        }
                    }
                }
            }
        }
        .desktopPage(item: $reviewing) { approval in DesktopHeldAnswerView(approval: approval).environment(store) }
    }
}
