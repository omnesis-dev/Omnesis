// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The automatic privacy check of a watch request: what it concluded, the reviewer's own words, what
/// it found, which model checked it and the policy it was reviewed under.
struct DesktopWatchCheckSection: View {
    let conclusion: String
    let review: PrivacyReviewRecord

    var body: some View {
        let labels = privacyFindingLabels(privacyReviewFindings(review))
        let model = [review.provider, review.model].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " / ")
        DesktopSection(title: "Privacy check") {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                DesktopWatchText(text: conclusion, identifier: "watch-request-check")
                if !review.rationale.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(verbatim: review.rationale).auditQuote().accessibilityIdentifier("watch-request-check-reason")
                }
                if !labels.isEmpty {
                    DesktopFlowLayout(spacing: 6) {
                        ForEach(labels, id: \.self) { label in
                            Text(label).font(DesktopDesignTokens.Typography.metadata)
                                .padding(.vertical, 4).padding(.horizontal, 8).background(DesktopTheme.selected, in: Capsule())
                        }
                    }
                }
                if !model.isEmpty {
                    Label(model, systemImage: "cpu")
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .textSelection(.enabled)
                }
                DesktopReviewedUnderRow(familyId: review.policyFamilyId, name: review.policyFamilyName, subject: "watch")
            }
        }
    }
}
