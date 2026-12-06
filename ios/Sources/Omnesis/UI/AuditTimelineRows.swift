// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The Audit timeline's rows. Every row has the same anatomy, whichever ledger
// it came from: the agent's mark and a sentence, an optional quotation, then
// a quiet status — a small mark in the outcome's colour and a muted label —
// with the time on the trailing edge. Colour is spent on the small mark only,
// so a long list of outcomes reads calmly and a failure still stands out.

extension AuditTimelineTone {
    var color: Color {
        switch self {
        case .done: PrivacyTone.released.foreground
        case .kept: PrivacyTone.kept.foreground
        case .review: PrivacyTone.review.foreground
        case .failed: PrivacyTone.failed.foreground
        case .waiting: PrivacyTone.waiting.foreground
        case .neutral: Theme.textMuted
        }
    }
}

/// A status mark and its label, then any detail, on one muted line.
@available(iOS 17.0, *)
struct AuditQuietStatus: View {
    let status: AuditTimelineStatus?
    var detail: String?
    /// An in-flight answer shows the working dots in place of its mark.
    var working = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            if let status {
                mark(status.tone)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                Text(statusText(status))
                    .scaledFont(size: 12, weight: .medium)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(2)
                    .truncationMode(.tail)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let detail {
                Text(detail)
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textMuted)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func statusText(_ status: AuditTimelineStatus) -> AttributedString {
        var text = AttributedString(status.label)
        if let detail {
            var rest = AttributedString(" · \(detail)")
            rest.foregroundColor = Theme.textMuted
            text += rest
        }
        return text
    }

    @ViewBuilder
    private func mark(_ tone: AuditTimelineTone) -> some View {
        if working {
            AgentWorkingDots().accessibilityHidden(true)
        } else if tone == .waiting {
            Circle()
                .stroke(tone.color, lineWidth: 1.5)
                .frame(width: 6, height: 6)
        } else {
            Circle()
                .fill(tone.color)
                .frame(width: 6, height: 6)
        }
    }
}

/// The shared frame: mark and sentence, the body, the time and an optional
/// chevron.
@available(iOS 17.0, *)
struct AuditTimelineRowFrame<Content: View>: View {
    let agent: PrivacyExternalAgent?
    let sentence: String
    let at: Int64
    var navigates = true
    var sentenceLineLimit = 3
    @ViewBuilder let content: Content

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.sm) {
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                HStack(alignment: .top, spacing: 7) {
                    AgentLogoMark(agent: agent, size: 16)
                        .padding(.top, 1)
                    Text(sentence)
                        .scaledFont(size: 14, weight: .semibold)
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(sentenceLineLimit)
                        .truncationMode(.tail)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                content
                    .padding(.leading, 23)
            }
            Spacer(minLength: 0)
            Text(auditTimelineTime(at))
                .scaledFont(size: 11)
                .monospacedDigit()
                .foregroundStyle(Theme.textMuted)
                .lineLimit(1)
                .accessibilityLabel(privacyAbsoluteDate(at))
            if navigates {
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.textMuted)
                    .padding(.top, 3)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, Theme.Spacing.sm)
        .contentShape(Rectangle())
    }
}

func auditTimelineTime(_ at: Int64) -> String {
    guard at > 0 else { return "Unknown" }
    return Date(timeIntervalSince1970: Double(at) / 1000).formatted(date: .omitted, time: .shortened)
}

/// A watch request and how it ended.
@available(iOS 17.0, *)
struct AuditReviewRow: View {
    let approval: PrivacySubscriptionApprovalSummary

    var body: some View {
        AuditTimelineRowFrame(agent: approval.integration, sentence: watchReviewSentence(approval), at: approval.createdAt) {
            Text("“\(watchReviewSummary(approval))”")
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            AuditQuietStatus(status: watchReviewStatus(approval))
        }
    }
}

/// One thing an agent did with a watch, or Omnesis did for it.
@available(iOS 17.0, *)
struct AuditActivityRow: View {
    let item: WatchAgentActivity
    var navigates = true

    var body: some View {
        let display = watchActivityDisplay(item)
        AuditTimelineRowFrame(
            agent: item.connection.externalAgent,
            sentence: display.sentence,
            at: item.at,
            navigates: navigates
        ) {
            if display.status != nil || display.detail != nil {
                AuditQuietStatus(status: display.status, detail: display.detail)
            }
        }
    }
}

#if DEBUG
#Preview("Audit rows") {
    ScrollView {
        VStack(spacing: 0) {
            ForEach(PreviewMocks.auditWatchActivity) { item in
                AuditActivityRow(item: item)
                Divider()
            }
            AuditReviewRow(approval: PreviewMocks.subscriptionApprovalDeclined)
        }
        .padding(.horizontal, Theme.Spacing.lg)
    }
    .background(Theme.bgPrimary)
    .environment(AppStore.preview())
    .omnesisColorScheme()
}
#endif

#endif
