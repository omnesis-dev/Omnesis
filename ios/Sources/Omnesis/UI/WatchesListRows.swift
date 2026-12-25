// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The two lines every row of the list is made of: what was asked, whole up to
/// two lines, and one quiet line under it.
@available(iOS 17.0, *)
struct WatchesListRowBody: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    /// The word that says how it is doing, when the row has one, coloured only
    /// when it asks for attention.
    var state: String?
    var stateColor = Theme.textSecondary
    let facts: String
    /// What asks for attention, in a sentence.
    var attention: String?
    var working = false

    var body: some View {
        HStack(spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                HStack(spacing: 6) {
                    if working { ProgressView().controlSize(.mini) }
                    line
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Theme.textSecondary)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 3)
                }
                if let attention {
                    Text(attention)
                        .font(.footnote)
                        .foregroundStyle(Theme.warning)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 3)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            GroupedChevron()
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var line: Text {
        guard let state else { return Text(verbatim: facts) }
        return Text(state).foregroundStyle(stateColor) + Text(verbatim: facts.isEmpty ? "" : " · \(facts)")
    }
}

/// One watch: what it is for, whether it is running, and how often it fired.
///
/// `state` replaces the runtime's status when the watch waits for the owner:
/// a watch whose request is not approved evaluates, but reaches nobody, and
/// calling it running would say it is already working.
@available(iOS 17.0, *)
struct WatchRow: View {
    let watch: WatchRecord
    var state: String?

    var body: some View {
        WatchesListRowBody(
            title: watchDisplayTitle(watch),
            state: state ?? watchStatusWord(watch.status),
            stateColor: watch.status == "paused" ? Theme.warning : Theme.textSecondary,
            facts: watchRowFacts(watch),
            attention: state == nil ? watchAttention(watch) : nil
        )
    }
}

/// A watch request waiting for the owner's approval.
///
/// Titled by the watch it would become when the runtime lists one, else by
/// the compiler's reading of the request — the sentence the owner approves.
@available(iOS 17.0, *)
struct WatchApprovalRequestRow: View {
    let approval: PrivacySubscriptionApprovalSummary
    let watch: WatchRecord?
    /// Fixed for snapshots; the live row says how long ago against the clock.
    var now: Date?

    var body: some View {
        WatchesListRowBody(
            title: watch.map(watchDisplayTitle) ?? approval.interpretedCondition.summary,
            facts: String(localized: "\(externalAgentNarrativeName(approval.integration)) asked for this") + " · " + askedAgo
        )
    }

    private var askedAgo: String {
        let formatter = RelativeDateTimeFormatter()
        formatter.dateTimeStyle = .named
        return formatter.localizedString(
            for: Date(timeIntervalSince1970: TimeInterval(approval.createdAt) / 1000),
            relativeTo: now ?? Date()
        )
    }
}

/// An agent's watch request still compiling. Says how long it has been going,
/// so a compile that takes a minute reads as working rather than stuck.
@available(iOS 17.0, *)
struct WatchCompilingRow: View {
    let request: WatchAgentRequest
    /// Fixed for snapshots; the live row counts up on its own.
    var now: Date?

    var body: some View {
        if let now {
            row(now)
        } else if request.queuedAhead == nil, request.startedAt != nil {
            TimelineView(.periodic(from: .now, by: 1)) { context in row(context.date) }
        } else {
            row(Date())
        }
    }

    private func row(_ now: Date) -> some View {
        let asked = String(localized: "\(externalAgentNarrativeName(request.externalAgent)) asked for a watch")
        return WatchesListRowBody(
            title: watchRequestTitle(request),
            facts: [asked, watchCompilingDetail(request, now: now)].compactMap(\.self).joined(separator: " · "),
            working: true
        )
    }
}

/// A recent request that ended without a watch, and why. Opens its compile
/// page, which says the same at length.
@available(iOS 17.0, *)
struct WatchNotCompiledRow: View {
    let request: WatchAgentRequest

    var body: some View {
        WatchesListRowBody(
            title: watchRequestTitle(request),
            facts: String(localized: "\(externalAgentNarrativeName(request.externalAgent)) asked for this")
                + " · " + watchNotCompiledReason(request.whyNotCompiled)
        )
    }
}

/// Says a watch waits for the owner's approval, and opens the request.
@available(iOS 17.0, *)
struct WatchPendingApprovalCard: View {
    let onReview: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            Text(String(localized: "This watch is waiting for your approval."))
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Button(action: onReview) {
                Text(String(localized: "Review request")).frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("watch-review-request")
        }
        .padding(.vertical, Theme.Spacing.xs)
    }
}
#endif
