// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// A watch request's privacy check, drawn from the same pieces an Answer
// exchange's check card uses: the check's actor line, the reviewer's own
// words, the findings chips and the policy it was reviewed under. A watch is
// reviewed for whether its existence signal may leave Omnesis, so the record
// is the same one an exchange carries.

/// Who asked for the watch, and what became of the request.
@available(iOS 17.0, *)
struct PrivacyWatchRequestHeader: View {
    let detail: PrivacySubscriptionApprovalDetail

    var body: some View {
        let decision = privacyWatchDecision(detail)
        let display = privacyWatchDecisionDisplay(decision)
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            HStack(alignment: .firstTextBaseline) {
                PrivacyActorLine(
                    kind: .external,
                    label: privacyWatchRequestTitle(integration: detail.integration, revision: detail.revision)
                )
                Spacer(minLength: Theme.Spacing.sm)
                Text(privacyRelativeDate(detail.createdAt))
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
            }
            PrivacyChip(text: display.label, tone: display.tone)
                .accessibilityIdentifier("privacy-watch-decision")
            if let note = privacyWatchDecisionNote(decision) {
                Text(note)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// The privacy policy's review of a watch: what it concluded, the reviewer's
/// summary, what it found, which model checked it and the policy it was reviewed under.
@available(iOS 17.0, *)
struct PrivacyWatchCheckCard: View {
    let detail: PrivacySubscriptionApprovalDetail
    let review: PrivacyReviewRecord

    /// Nil when no check ran.
    init?(detail: PrivacySubscriptionApprovalDetail) {
        guard let review = detail.privacyReview else { return nil }
        self.detail = detail
        self.review = review
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            PrivacyActorLine(kind: .check, label: "Privacy check")
            if let conclusion = privacyWatchCheckSentence(detail) {
                Text(conclusion)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("privacy-watch-check")
            }
            if let rationale = trimmed(review.rationale) {
                PrivacyQuote(text: rationale, role: "privacy check summary", size: 13)
            }
            PrivacyFindingChips(findings: privacyReviewFindings(review))
            if let model = modelLine {
                Text("Checked by \(model).")
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
            }
            if let policy = review.reviewedPolicy {
                PrivacyReviewedUnderRow(policy: policy)
            }
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary)
        .overlay {
            RoundedRectangle(cornerRadius: Theme.Radius.medium)
                .stroke(Theme.borderLight, lineWidth: 1)
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
    }

    private var modelLine: String? {
        let parts = [review.provider, review.model].compactMap(trimmed)
        return parts.isEmpty ? nil : parts.joined(separator: " / ")
    }

    private func trimmed(_ value: String?) -> String? {
        let text = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return text.isEmpty ? nil : text
    }
}

#if DEBUG
#Preview("Watch check card") {
    NavigationStack {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                PrivacyWatchRequestHeader(detail: PreviewMocks.subscriptionApprovalPolicyAskedDetail)
                PrivacyWatchCheckCard(detail: PreviewMocks.subscriptionApprovalPolicyAskedDetail)
            }
            .padding(Theme.Spacing.lg)
        }
    }
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif
#endif
