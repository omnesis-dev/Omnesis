// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The Answer pieces of the Audit timeline: the review card a held answer is
// decided on, pinned above the timeline, and the row an exchange takes in it.

// MARK: - The review card

/// One held answer, decided in place. Never navigates: a decision this
/// consequential should not be one tap away behind a disclosure.
@available(iOS 17.0, *)
struct PrivacyReviewCard: View {
    let review: PrivacyPendingReview
    var busy: String?
    var error: String?
    let onApprove: () -> Void
    let onDeny: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            header
            PrivacyQuote(text: review.question, role: "question", size: 16)
            heldAnswer
            reason
            if let error {
                PrivacyBanner(text: error, tone: .error)
            }
            actions
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary)
        .overlay {
            RoundedRectangle(cornerRadius: Theme.Radius.large)
                .stroke(PrivacyTone.review.foreground.opacity(0.45), lineWidth: 1)
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            PrivacyActorLine(kind: .external, label: "\(review.agentName) asked")
            Spacer(minLength: Theme.Spacing.sm)
            Text(privacyRelativeDate(review.createdAt))
                .scaledFont(size: 11)
                .foregroundStyle(Theme.textMuted)
        }
    }

    private var heldAnswer: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            Text("Answer held inside Omnesis")
                .scaledFont(size: 11, weight: .semibold)
                .foregroundStyle(Theme.textSecondary)
            if review.candidateAvailable, let answer = review.candidateAnswer {
                PrivacyAnswerBlock(answer: answer, role: "held answer", tinted: true)
                if let citations = privacyReviewCitationList(review) {
                    PrivacyCitationListView(list: citations)
                        .padding(.top, Theme.Spacing.xs)
                }
            } else {
                VStack(alignment: .leading, spacing: 3) {
                    Text("The exact answer is unavailable.")
                        .scaledFont(size: 13, weight: .semibold)
                        .foregroundStyle(Theme.textPrimary)
                    Text("It cannot be shared from here. You can still choose not to share it.")
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(Theme.Spacing.sm)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.warning.opacity(0.1))
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.small))
            }
        }
    }

    private var reason: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            Text(review.pause.title)
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
            // The pause reads either as Omnesis explaining itself or as the
            // reviewer's own sentence, and only the second is a quotation.
            if review.pause.quotesTheReviewer {
                PrivacyQuote(text: review.pause.message, role: "privacy check summary", size: 13)
            } else {
                Text(review.pause.message)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            PrivacyFindingChips(findings: review.findings, limit: 3)
        }
    }

    private var actions: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Theme.Spacing.sm) {
                shareButton
                denyButton
            }
            VStack(spacing: Theme.Spacing.sm) {
                shareButton
                denyButton
            }
        }
    }

    private var shareButton: some View {
        Button(action: onApprove) {
            Text(shareLabel)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .tint(Theme.accent)
        .disabled(busy != nil || !review.candidateAvailable)
    }

    private var shareLabel: String {
        if busy == "approve" { return "Approving…" }
        return "Share once"
    }

    private var denyButton: some View {
        Button(role: .destructive, action: onDeny) {
            Text(busy == "deny" ? "Not sharing…" : "Don’t share")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .disabled(busy != nil)
    }
}

// MARK: - The feed

/// An exchange's outcome on its feed row: the quiet status every Audit row
/// uses, with the working dots while an answer is still on its way.
@available(iOS 17.0, *)
struct PrivacyFeedOutcomeStatus: View {
    let exchange: PrivacyExchangePresentation

    var body: some View {
        let display = privacyFeedOutcomeDisplay(exchange)
        AuditQuietStatus(
            status: AuditTimelineStatus(label: display.label, tone: auditTimelineTone(display.tone)),
            detail: privacyFeedFiringDetail(exchange),
            working: privacyExchangeNeedsPolling(exchange)
        )
    }
}

@available(iOS 17.0, *)
struct PrivacyFeedFilterBar: View {
    @Binding var selection: PrivacyFeedFilter
    let exchanges: [PrivacyExchangePresentation]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Theme.Spacing.xs) {
                ForEach(PrivacyFeedFilter.allCases) { filter in
                    Button {
                        selection = filter
                    } label: {
                        Text("\(filter.label) \(count(for: filter))")
                            .scaledFont(size: 12, weight: .semibold)
                            .foregroundStyle(
                                selection == filter ? Theme.bgPrimary : Theme.textSecondary
                            )
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(
                                selection == filter ? Theme.textPrimary : Theme.bgSecondary,
                                in: Capsule()
                            )
                            .overlay {
                                if selection != filter {
                                    Capsule().stroke(Theme.borderLight, lineWidth: 1)
                                }
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(filter.label)
                    .accessibilityValue(
                        "\(count(for: filter)) loaded, "
                            + (selection == filter ? "selected" : "not selected")
                    )
                }
            }
        }
    }

    private func count(for filter: PrivacyFeedFilter) -> Int {
        exchanges.filter { privacyFeedFilterMatches(filter, exchange: $0) }.count
    }
}

/// One exchange, one row. The question is the row's identity; the outcome and
/// the time say what became of it.
@available(iOS 17.0, *)
struct PrivacyFeedRow: View {
    let exchange: PrivacyExchangePresentation
    /// The instant the row is placed at. The timeline orders answers by when
    /// they were asked, so it shows that time rather than the latest change.
    var at: Int64?

    var body: some View {
        AuditTimelineRowFrame(
            agent: exchange.externalAgent,
            sentence: "\(externalAgentNarrativeName(exchange.externalAgent)) asked",
            at: at ?? exchange.presentationTimestamp,
            sentenceLineLimit: 1
        ) {
            Text("“\(exchange.question)”")
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            PrivacyFeedOutcomeStatus(exchange: exchange)
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct PrivacyReviewCardHarness: View {
    let review: PrivacyPendingReview

    var body: some View {
        ScrollView {
            PrivacyReviewCard(
                review: review,
                onApprove: {},
                onDeny: {}
            )
            .padding()
        }
        .background(Theme.bgPrimary)
    }
}

#Preview("Privacy review card — pending") {
    PrivacyReviewCardHarness(
        review: PrivacyPendingReview(detail: PreviewMocks.privacyApprovalDetail)
    )
    .omnesisColorScheme()
}

// Built from the feed's exchange, as the pinned card is: the draft was
// recorded, so the citations list marks what the check already withheld.
#Preview("Privacy review card — pending with withheld citations") {
    if let review = PrivacyPendingReview(exchange: PreviewMocks.privacyPendingCitationExchange) {
        PrivacyReviewCardHarness(review: review)
            .environment(AppStore.preview())
            .omnesisColorScheme()
    }
}

#Preview("Privacy review card — check unavailable") {
    PrivacyReviewCardHarness(
        review: PrivacyPendingReview(detail: PreviewMocks.privacyUnavailableApproval)
    )
    .omnesisColorScheme()
}

#Preview("Privacy feed — answers in progress") {
    VStack(alignment: .leading, spacing: Theme.Spacing.md) {
        PrivacyFeedRow(exchange: PreviewMocks.privacyRunningExchange)
        PrivacyFeedRow(exchange: PreviewMocks.privacyCheckingExchange)
    }
    .padding(Theme.Spacing.lg)
    .background(Theme.bgPrimary)
    .omnesisColorScheme()
}

#Preview("Privacy feed rows") {
    NavigationStack {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(PreviewMocks.privacyExchangeFeed) { exchange in
                    PrivacyFeedRow(exchange: exchange)
                    Divider().background(Theme.borderLight)
                }
            }
            .padding(.horizontal, Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary)
    }
    .omnesisColorScheme()
}
#endif

#endif
