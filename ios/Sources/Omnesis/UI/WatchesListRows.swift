// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One watch: what it is for, whether it is running, and what it has said.
///
/// `chip` replaces the runtime's status when the watch waits for the owner:
/// a watch whose request is not approved evaluates, but reaches nobody, and
/// calling it running would say it is already working.
@available(iOS 17.0, *)
struct WatchRow: View {
    let watch: WatchRecord
    var chip: WatchStateChip?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                // What the watch is for, before what it is called. A list of
                // slugs tells a reader which watches exist and nothing about
                // which one they are looking for.
                Text(watchDisplayTitle(watch))
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                Spacer(minLength: 8)
                chip ?? WatchStateChip(status: watch.status)
            }
            Text(watchNameAndFirings(watch))
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(1)
            // Who asked for it, and where a firing goes. Side by side while
            // both fit, stacked when they do not: an integration's name appears
            // in each of them, and two long ones on one line truncate to a pair
            // of half-words that name nobody.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    WatchIndicator(text: watchAskedBy(watch))
                    WatchIndicator(text: watchDeliveryLabel(watch))
                }
                VStack(alignment: .leading, spacing: 4) {
                    WatchIndicator(text: watchAskedBy(watch))
                    WatchIndicator(text: watchDeliveryLabel(watch))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // Only the verdicts there is something to do about. A mark on every
            // row makes the mark mean nothing.
            if let verdict = watch.verdict, let label = verdict.mark {
                WatchVerdictMark(label: label, because: verdict.because)
            }
            // Only when there is one: a row that always carried a line of small
            // print would train the reader to skip the line that matters.
            if let note = watch.note, !note.isEmpty {
                Text(note)
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, Theme.Spacing.md)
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
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(watch.map(watchDisplayTitle) ?? approval.interpretedCondition.summary)
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                Spacer(minLength: 8)
                WatchStateChip.needsApproval
            }
            Text(String(localized: "\(externalAgentNarrativeName(approval.integration)) asked for this"))
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(1)
            Text(askedAgo)
                .font(.caption2)
                .foregroundStyle(Theme.textMuted)
        }
        .padding(.vertical, Theme.Spacing.md)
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
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(watchRequestTitle(request))
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                Spacer(minLength: 8)
                WatchStateChip.compiling
            }
            Text(String(localized: "\(externalAgentNarrativeName(request.externalAgent)) asked for a watch"))
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(1)
            if let now {
                detail(now)
            } else if request.queuedAhead == nil, request.startedAt != nil {
                TimelineView(.periodic(from: .now, by: 1)) { context in detail(context.date) }
            } else {
                detail(Date())
            }
        }
        .padding(.vertical, Theme.Spacing.md)
    }

    @ViewBuilder
    private func detail(_ now: Date) -> some View {
        if let text = watchCompilingDetail(request, now: now) {
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text(text)
                    .font(.caption2)
                    .monospacedDigit()
                    .foregroundStyle(Theme.textMuted)
            }
        }
    }
}

/// A recent request that ended without a watch, and why. Opens its compile
/// page, which says the same at length.
@available(iOS 17.0, *)
struct WatchNotCompiledRow: View {
    let request: WatchAgentRequest

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(watchRequestTitle(request))
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(2)
                Spacer(minLength: 8)
                WatchStateChip.notCompiled
            }
            Text(watchNotCompiledSubtitle(request))
                .font(.caption)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(2)
            Text(watchNotCompiledReason(request.whyNotCompiled))
                .font(.caption2)
                .foregroundStyle(Theme.textMuted)
                .lineLimit(3)
        }
        .padding(.vertical, Theme.Spacing.md)
    }
}

/// What a watch is doing, in a word: coloured so the one that needs attention
/// is the one that draws the eye.
@available(iOS 17.0, *)
struct WatchStateChip: View {
    let label: String
    let tint: Color

    static var needsApproval: WatchStateChip {
        WatchStateChip(label: String(localized: "Needs approval"), tint: Theme.warning)
    }

    static var changeNeedsApproval: WatchStateChip {
        WatchStateChip(label: String(localized: "Change needs approval"), tint: Theme.warning)
    }

    static var notCompiled: WatchStateChip {
        WatchStateChip(label: String(localized: "Not compiled"), tint: Theme.warning)
    }

    static var compiling: WatchStateChip {
        WatchStateChip(label: String(localized: "Compiling"), tint: Theme.textSecondary)
    }

    init(label: String, tint: Color) {
        self.label = label
        self.tint = tint
    }

    /// Running, held, or finished, from the runtime's status.
    init(status: String) {
        switch status {
        case "active": self.init(label: String(localized: "running"), tint: Theme.accent)
        case "paused": self.init(label: String(localized: "held"), tint: Theme.warning)
        case "retired": self.init(label: String(localized: "finished"), tint: Theme.textSecondary)
        default: self.init(label: status, tint: Theme.textSecondary)
        }
    }

    var body: some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(tint.opacity(0.18), in: Capsule())
            .foregroundStyle(tint)
    }
}

/// A group's heading in the Watches list.
@available(iOS 17.0, *)
struct WatchesGroupHeader: View {
    let title: String
    let count: Int

    var body: some View {
        HStack {
            Text(title.uppercased())
            Spacer()
            Text(count.formatted())
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(Theme.textSecondary)
    }
}

/// What the watch is for, and whether it is running.
///
/// The reason this screen exists. The banner that led here carries the
/// operator's own words and nothing about what was found — an APNs body renders
/// on a locked screen and reaches Apple in plaintext — so a person arriving
/// needs the claim restated before a list of instants means anything.
@available(iOS 17.0, *)
struct WatchSummary: View {
    /// The listing's row, when this screen was reached with one.
    var watch: WatchRecord?
    /// The watch's own page once read. It says what the watch is doing now,
    /// where the row says what it was doing when the list was read.
    var page: WatchPage?
    /// Whether this watch has a disclosure. When it does, where its firings go
    /// is said once, in the section that also says what it was approved to send
    /// — stating it here as well would print one fact twice, under two different
    /// names for the same integration.
    let disclosed: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let request = page?.request ?? watch?.request {
                Text(request)
                    .font(.body)
                    .foregroundStyle(Theme.textPrimary)
            }
            if !disclosed, let watch {
                Text(watchDeliverySentence(watch))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            if let name = page?.name ?? watch?.name, !name.isEmpty {
                Text(name)
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            HStack(spacing: 8) {
                if awaitsApproval {
                    WatchStateChip.needsApproval
                } else if let status = page?.status ?? watch?.status, !status.isEmpty {
                    WatchStateChip(status: status)
                }
                if let standing {
                    Text(standing)
                        .font(.caption)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            if let addedAt = page?.addedAt {
                Text(String(localized: "Added \(addedAt.formatted(date: .abbreviated, time: .omitted))"))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .padding(.vertical, 6)
    }

    private var awaitsApproval: Bool {
        if let page { return page.disclosure?.status == "pending_approval" }
        return watch.map(watchAwaitsApproval) ?? false
    }

    /// Who paused it, else why it stopped.
    private var standing: String? {
        guard let page else { return watch?.note.flatMap { $0.isEmpty ? nil : $0 } }
        return watchPausedByLabel(page) ?? page.note.flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// Says a watch waits for the owner's approval, and opens the request.
@available(iOS 17.0, *)
struct WatchPendingApprovalCard: View {
    let onReview: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Label(String(localized: "This watch is waiting for your approval."), systemImage: "hand.raised")
                .font(.subheadline)
                .foregroundStyle(Theme.warning)
            Button(action: onReview) {
                Text(String(localized: "Review request")).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("watch-review-request")
        }
        .padding(.vertical, 6)
    }
}
#endif
