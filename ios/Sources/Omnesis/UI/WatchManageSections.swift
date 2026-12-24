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

/// What the watch is for, how it is doing, and the switch that pauses it.
@available(iOS 17.0, *)
struct WatchPageHeader: View {
    /// The listing's row, when this screen was reached with one.
    var watch: WatchRecord?
    /// The watch's own page once read. It says what the watch is doing now,
    /// where the row says what it was doing when the list was read.
    var page: WatchPage?
    /// Whether the watch tells an app. When it does, where its firings go is
    /// said once, beside what it was approved to send.
    let disclosed: Bool
    let controls: WatchPageControls

    var body: some View {
        PageHeader(title: watchPageTitle(watch: watch, page: page).title) {
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Theme.Spacing.md) {
                        StatusLine(text: status.text, color: status.color)
                        Spacer(minLength: 0)
                        pause
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        StatusLine(text: status.text, color: status.color)
                        pause
                    }
                }
                if controls.saysHere, let failure = controls.failure {
                    GroupedOutcome(text: failure, failed: true)
                } else if controls.saysHere, let notice = controls.notice {
                    GroupedOutcome(text: notice.label, failed: notice.tone == .bad)
                }
                ForEach(facts, id: \.self) { fact in
                    Text(fact).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
        }
    }

    private var awaitsApproval: Bool {
        if let page { return page.disclosure?.status == "pending_approval" }
        return watch.map(watchAwaitsApproval) ?? false
    }

    private var status: (text: String, color: Color) {
        if awaitsApproval { return (String(localized: "Needs approval"), Theme.warning) }
        let status = page?.status ?? watch?.status ?? ""
        let text = page.flatMap(watchPausedByLabel) ?? watchStatusWord(status)
        switch status {
        case "active": return (text, Theme.success)
        case "paused": return (text, Theme.warning)
        default: return (text, Theme.textSecondary)
        }
    }

    /// Why it stopped or what is wrong, where its firings go, and who asked.
    private var facts: [String] {
        let current = page?.status ?? watch?.status ?? ""
        let stop = page.map { watchStop(status: $0.status, stoppedCause: $0.stoppedCause, note: $0.note) }
            ?? watch.flatMap { watchStop(status: $0.status, stoppedCause: $0.stoppedCause, note: $0.note) }
        // An update that needs the owner's OK has a group of its own.
        let why = stop == .drifted && page != nil ? nil : watchStopSentence(stop)
        let wrong = current == "active" ? watchVerdictWords(watch?.verdict) : nil
        let reach = disclosed ? nil : watch.map(watchDeliverySentence)
        let added = page?.addedAt.map { String(localized: "Added \($0.formatted(date: .abbreviated, time: .omitted))") }
        let label = watchPageTitle(watch: watch, page: page).label
        let origin = [label, watch.map(watchAskedBy), added].compactMap(\.self).joined(separator: " · ")
        return [why, wrong, reach, origin.isEmpty ? nil : origin].compactMap(\.self)
    }

    @ViewBuilder
    private var pause: some View {
        if controls.canPause, let page, watchOwnerPausable(page) {
            let paused = page.status == "paused"
            Button { controls.onSetPaused(!paused) } label: {
                HStack(spacing: 6) {
                    if controls.busy == .pause || controls.busy == .resume {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: paused ? "play.fill" : "pause.fill").accessibilityHidden(true)
                    }
                    Text(pauseLabel(paused: paused))
                }
                .font(.body.weight(.medium))
                .foregroundStyle(Theme.accent)
                .frame(minHeight: Theme.tapTarget)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(controls.busy != nil)
            .accessibilityIdentifier("watch-pause-resume")
        }
    }

    private func pauseLabel(paused: Bool) -> String {
        switch controls.busy {
        case .pause: String(localized: "Pausing…")
        case .resume: String(localized: "Resuming…")
        default: String(localized: paused ? "Resume" : "Pause")
        }
    }
}

/// The way to the watch's other pages, and what it tells the app it wakes.
@available(iOS 17.0, *)
struct WatchManageSection: View {
    let page: WatchPage?
    let disclosure: WatchDisclosure?
    let controls: WatchPageControls
    var onAudit: (() -> Void)?

    private var app: String? {
        watchAppName(agent: page?.externalAgent, disclosure: disclosure ?? page?.disclosure)
    }

    var body: some View {
        if page != nil || onAudit != nil || disclosure != nil {
            Section {
                if let delivery = page?.delivery {
                    GroupedOpenRow(
                        title: String(localized: "Delivery"),
                        caption: watchRouteSummary(delivery.route, app: app).label,
                        symbol: "paperplane"
                    ) { controls.onOpen(.delivery) }
                        .accessibilityIdentifier("watch-open-delivery")
                }
                if page != nil {
                    GroupedOpenRow(
                        title: String(localized: "Instructions & approvals"),
                        caption: instruction,
                        symbol: "list.bullet.clipboard"
                    ) { controls.onOpen(.history) }
                        .accessibilityIdentifier("watch-open-history")
                }
                if let onAudit {
                    GroupedOpenRow(
                        title: String(localized: "Watch activity"),
                        caption: String(localized: "What it sent and what was asked about it"),
                        symbol: "clock.arrow.circlepath",
                        action: onAudit
                    )
                    .accessibilityIdentifier("watch-open-audit")
                }
            } footer: {
                if let disclosure {
                    Text(footer(disclosure)).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
            .groupedRows()
        }
    }

    private var instruction: String? {
        let text = (disclosure ?? page?.disclosure)?.instruction?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return text.isEmpty ? nil : text
    }

    /// With its own page to open, what the app is asked to do is said there;
    /// without one it is said here.
    private func footer(_ disclosure: WatchDisclosure) -> String {
        let learns = String(localized: """
        It is told only that the watch fired. What it matched is shared only as your privacy policy allows.
        """)
        guard page == nil else { return String(localized: "Wakes \(app ?? String(localized: "an agent")).") + " " + learns }
        return watchDisclosureWakeSentence(disclosure) + " " + learns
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

/// An update changed what the watch reads, so it waits for the owner's OK.
@available(iOS 17.0, *)
struct WatchDriftCard: View {
    /// Nil on a gateway that does not say what changed.
    let drift: WatchDrift?
    let controls: WatchPageControls

    @State private var showingChanges = false

    private var changes: [String] {
        (drift?.changedEntries.map(\.text) ?? []) + (drift?.diagnostics.map(\.message) ?? [])
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            Text(String(localized: "Omnesis was updated and this watch needs your OK to continue."))
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Button(action: controls.onRestamp) {
                HStack {
                    if controls.busy == .restamp { ProgressView().controlSize(.small) }
                    Text(String(localized: "Resume"))
                }
                .frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.borderedProminent)
            .disabled(controls.busy != nil)
            .accessibilityIdentifier("watch-restamp")
        }
        .padding(.vertical, Theme.Spacing.xs)
        if !changes.isEmpty {
            GroupedDisclosure(title: String(localized: "What changed"), isExpanded: $showingChanges) {
                ForEach(changes, id: \.self) { change in
                    Text(verbatim: change).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
        }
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
                It stops watching, and every firing it recorded goes with it. This cannot be undone.
                """
            ))
        }
        .alert("Delete this record permanently?", isPresented: $confirmPurge) {
            Button("Delete", role: .destructive, action: onPurge)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(String(localized:
                """
                The watch stays. What goes is the record of what you approved and what it sent. This cannot be undone.
                """
            ))
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
private struct WatchManageHarness: View {
    let page: WatchPage

    var body: some View {
        let controls = WatchPageControls(canPause: true)
        Form {
            Section { WatchPageHeader(page: page, disclosed: page.disclosure != nil, controls: controls) }
            if page.drift != nil { Section { WatchDriftCard(drift: page.drift, controls: controls) }.groupedRows() }
            WatchManageSection(page: page, disclosure: page.disclosure, controls: controls, onAudit: {})
        }
        .groupedPage()
        .omnesisColorScheme()
    }
}

@available(iOS 17.0, *)
#Preview("Watch manage — running") {
    WatchManageHarness(page: PreviewMocks.watchPage())
}

@available(iOS 17.0, *)
#Preview("Watch manage — stopped by an update") {
    WatchManageHarness(page: PreviewMocks.watchPageDrifted)
}
#endif
#endif
