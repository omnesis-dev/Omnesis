// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The pages a watch's own page opens.
@available(iOS 17.0, *)
enum WatchPageDestination: Hashable {
    case delivery
    case history
    /// One line of the ledger, by the row's own identity.
    case firing(String)
}

/// What the owner can do on the watch's page, and how the last of it went.
@available(iOS 17.0, *)
struct WatchPageControls {
    var busy: WatchPageAction?
    var lastAction: WatchPageAction?
    var notice: WatchDeliveryLine?
    var failure: String?
    /// Whether the gateway lets the owner pause and resume (`watchOwnerPause`).
    var canPause = false
    var onSetPaused: (Bool) -> Void = { _ in }
    var onRestamp: () -> Void = {}
    var onOpen: (WatchPageDestination) -> Void = { _ in }

    /// The actions this page runs itself; a test or a hook change says how it
    /// went on the Delivery page.
    var saysHere: Bool {
        switch lastAction {
        case .pause, .resume, .restamp, .remove, .purge: true
        default: false
        }
    }
}

/// Pause or resume, what stopped it, and the way to the watch's other pages.
@available(iOS 17.0, *)
struct WatchManageSections: View {
    let page: WatchPage
    let controls: WatchPageControls

    private var drifted: Bool {
        isDriftedWatch(status: page.status, stoppedCause: page.stoppedCause, note: page.note)
    }

    private var app: String? {
        watchAppName(agent: page.externalAgent, disclosure: page.disclosure)
    }

    var body: some View {
        if drifted {
            Section {
                WatchDriftCard(drift: page.drift, busy: controls.busy == .restamp, onRestamp: controls.onRestamp)
                    .disabled(controls.busy != nil)
            }
            .listRowBackground(Theme.bgPrimary)
        }
        Section {
            if controls.canPause, watchOwnerPausable(page) {
                let paused = page.status == "paused"
                Button {
                    controls.onSetPaused(!paused)
                } label: {
                    HStack {
                        Label(pauseLabel(paused: paused), systemImage: paused ? "play.fill" : "pause.fill")
                        Spacer()
                        if controls.busy == .pause || controls.busy == .resume { ProgressView().controlSize(.small) }
                    }
                    .frame(minHeight: 44)
                }
                .disabled(controls.busy != nil)
                .accessibilityIdentifier("watch-pause-resume")
            }
            if controls.saysHere { WatchActionOutcome(notice: controls.notice, failure: controls.failure) }
            if let delivery = page.delivery {
                let route = watchRouteSummary(delivery.route, app: app)
                link(String(localized: "Delivery"), systemImage: "paperplane", detail: route.label, tone: route.tone) {
                    controls.onOpen(.delivery)
                }
                .accessibilityIdentifier("watch-open-delivery")
            }
            link(String(localized: "Instructions & approvals"), systemImage: "list.bullet.clipboard") {
                controls.onOpen(.history)
            }
            .accessibilityIdentifier("watch-open-history")
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func pauseLabel(paused: Bool) -> String {
        switch controls.busy {
        case .pause: String(localized: "Pausing…")
        case .resume: String(localized: "Resuming…")
        default: title(paused: paused)
        }
    }

    private func title(paused: Bool) -> String {
        paused ? String(localized: "Resume") : String(localized: "Pause")
    }

    private func link(
        _ title: String,
        systemImage: String,
        detail: String? = nil,
        tone: WatchCopyTone = .neutral,
        action: @escaping () -> Void
    )
        -> some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.sm) {
                Label(title, systemImage: systemImage)
                    .foregroundStyle(Theme.textPrimary)
                Spacer(minLength: Theme.Spacing.sm)
                if let detail {
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(tone.tint)
                        .multilineTextAlignment(.trailing)
                }
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 44)
        }
    }
}

extension WatchCopyTone {
    @available(iOS 17.0, *)
    var tint: Color {
        switch self {
        case .good: Theme.success
        case .attention: Theme.warning
        case .bad: Theme.danger
        case .neutral: Theme.textSecondary
        }
    }
}

/// What an action did or a test came back with, or why it did not go through.
@available(iOS 17.0, *)
struct WatchActionOutcome: View {
    let notice: WatchDeliveryLine?
    let failure: String?

    var body: some View {
        if let failure {
            Label(failure, systemImage: "exclamationmark.triangle")
                .font(.caption)
                .foregroundStyle(Theme.danger)
        } else if let notice {
            Text(notice.label)
                .font(.caption)
                .foregroundStyle(notice.tone.tint)
        }
    }
}

/// Why Omnesis stopped the watch when what it reads changed, and the button
/// that accepts the change.
@available(iOS 17.0, *)
struct WatchDriftCard: View {
    /// Nil on a gateway that does not say what changed.
    let drift: WatchDrift?
    let busy: Bool
    let onRestamp: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Label(
                String(localized: "Paused because what this watch reads has changed."),
                systemImage: "exclamationmark.triangle"
            )
            .font(.subheadline)
            .foregroundStyle(Theme.warning)
            if let drift, !drift.changedEntries.isEmpty {
                Text(String(localized: "Changed on this watch's surface:"))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
                ForEach(Array(drift.changedEntries.enumerated()), id: \.offset) { _, entry in
                    Text(verbatim: "• \(entry.text)")
                        .font(.caption)
                        .foregroundStyle(Theme.textPrimary)
                }
            }
            ForEach(Array((drift?.diagnostics ?? []).enumerated()), id: \.offset) { _, diagnostic in
                Text(diagnostic.message)
                    .font(.caption)
                    .foregroundStyle(Theme.danger)
            }
            Button(action: onRestamp) {
                HStack {
                    if busy { ProgressView().controlSize(.small) }
                    Text(drift?.needsReview == true ? "Accept & resume" : "Re-stamp")
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("watch-restamp")
        }
        .padding(.vertical, 6)
    }
}

/// The actions that end something, each behind a confirmation that says what
/// is lost.
@available(iOS 17.0, *)
struct WatchPageMenu: View {
    let page: WatchPage
    let busy: Bool
    let onRemove: () -> Void
    let onPurge: () -> Void

    @State private var confirmRemove = false
    @State private var confirmPurge = false

    var body: some View {
        Menu {
            if canPurgePrivacySubscription(page.disclosure?.status ?? "") {
                Button("Delete this record permanently", systemImage: "doc.badge.minus", role: .destructive) { confirmPurge = true }
            }
            Button("Remove watch", systemImage: "trash", role: .destructive) { confirmRemove = true }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .disabled(busy)
        .accessibilityLabel("More actions for this watch")
        .alert("Remove this watch?", isPresented: $confirmRemove) {
            Button("Remove watch", role: .destructive, action: onRemove)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(String(localized:
                """
                It stops watching, and everything the runtime holds for it — its place in the journal, what it has already looked \
                at, and every firing it recorded — goes with it. This cannot be undone.
                """
            ))
        }
        .alert("Delete this record permanently?", isPresented: $confirmPurge) {
            Button("Delete", role: .destructive, action: onPurge)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(String(localized:
                """
                The watch stays. What goes is the record of what was approved and every disclosure it accounts for. Only a record \
                that has already ended can be deleted, and this cannot be undone.
                """
            ))
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch manage — running") {
    List { WatchManageSections(page: PreviewMocks.watchPage(), controls: WatchPageControls(canPause: true)) }
        .listStyle(.plain)
}

@available(iOS 17.0, *)
#Preview("Watch manage — stopped by a change") {
    List { WatchManageSections(page: PreviewMocks.watchPageDrifted, controls: WatchPageControls(canPause: true)) }
        .listStyle(.plain)
}
#endif
#endif
