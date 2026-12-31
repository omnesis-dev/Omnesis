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

/// Detail requests are scoped to the selected task. Each conversation page arrives oldest first,
/// and a page cursor points further into the past. A long timeline may straddle two pages.
struct DesktopAuditRecord {
    let exchange: PrivacyExchangePresentation
    let events: [PrivacyAuditEventSummary]

    init(exchange: PrivacyExchangePresentation, events: [PrivacyAuditEventSummary]) {
        self.exchange = exchange
        self.events = events.filter { $0.taskId == exchange.taskId }
    }

    static func load(client: PrivacyClient, exchange: PrivacyExchangePresentation) async throws -> DesktopAuditRecord {
        async let detail = findExchange(client, exchange)
        async let events = findEvents(client, exchange)
        return try await DesktopAuditRecord(exchange: detail, events: events)
    }

    private static func findExchange(_ client: PrivacyClient, _ selected: PrivacyExchangePresentation) async throws
        -> PrivacyExchangePresentation {
        var cursor: String?
        for _ in 0 ..< 20 {
            try Task.checkCancellation()
            let page = try await client.listExchanges(
                conversationId: selected.conversationId, limit: 50, cursor: cursor, includeAgentTracesTaskId: selected.taskId
            )
            if let match = page.exchanges.first(where: {
                $0.taskId == selected.taskId && $0.conversationId == selected.conversationId
            }) { return match }
            guard let previous = page.previousCursor, previous != cursor else { break }
            cursor = previous
        }
        throw DesktopAPIError.message("This exchange could not be found in the conversation.")
    }

    private static func findEvents(_ client: PrivacyClient, _ selected: PrivacyExchangePresentation) async throws
        -> [PrivacyAuditEventSummary] {
        var cursor: String?
        var result: [PrivacyAuditEventSummary] = []
        for _ in 0 ..< 20 {
            try Task.checkCancellation()
            let page = try await client.listEvents(conversationId: selected.conversationId, limit: 100, cursor: cursor)
            let matched = page.events.filter { $0.taskId == selected.taskId }
            if matched.isEmpty, !result.isEmpty { break }
            result.insert(contentsOf: matched, at: 0)
            guard !matched.contains(where: { $0.kind == .externalRequest }),
                  let previous = page.previousCursor, previous != cursor else { break }
            cursor = previous
        }
        return result
    }
}

struct DesktopAuditExchangeView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var phase
    let exchange: PrivacyExchangePresentation
    var context: DesktopAPIContext?
    /// Already recorded events for previews and render tests without a connection.
    var events: [PrivacyAuditEventSummary] = []
    @State private var record: DesktopAuditRecord?
    @State private var live: DesktopAuditLiveAttempt?
    @State private var reviewing: PrivacyApprovalSummary?
    @State private var openedWatch: DesktopWatchSummary?
    @State private var reload = 0
    @State private var failed = false
    @State private var confirmingDelete = false
    @State private var deleting = false
    @State private var deleteFailure: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let context, context !== store.apiContext {
            DesktopInlineFailure(message: "The library connection changed. Reopen this request from Audit.")
        } else {
            page
                .task(id: reload) { await refresh() }
                .task(id: following) { await follow() }
                .onChange(of: phase) { if phase == .active { reload += 1 } }
                .desktopPage(item: $reviewing, onDismiss: { reload += 1 }) { approval in
                    DesktopHeldAnswerView(approval: approval).environment(store)
                }
                .desktopPage(item: $openedWatch) { DesktopWatchView(watch: $0).environment(store) }
                .confirmationDialog("Delete this conversation from Audit?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                    Button("Delete Conversation", role: .destructive) { delete() }.accessibilityIdentifier("audit-delete-confirm")
                } message: {
                    Text("It removes the record of every question and answer in it. What an assistant already received stays with it. This can’t be undone.")
                }
        }
    }

    private var page: some View {
        let shown = record?.exchange ?? exchange
        let status = DesktopAuditOutcome.status(shown.outcome)
        return DesktopPage(title: status.1, subtitle: externalAgentNarrativeName(shown.externalAgent), accessory: { actions }) {
            if let deleteFailure {
                DesktopInlineFailure(message: deleteFailure).accessibilityIdentifier("audit-delete-failure")
            }
            if let firing = shown.watchFiring {
                DesktopRowGroup {
                    DesktopListRow(
                        title: "About a watch that fired", art: DesktopIdentityArt(symbol: "eye"), action: openWatch(firing.watchId)
                    ).accessibilityIdentifier("audit-watch-firing")
                }
            }
            if failed {
                DesktopInlineFailure(
                    message: "The full history could not be refreshed. Showing the last available record.", retryTitle: "Try Again"
                ) { reload += 1 }
            }
            if context != nil, record == nil, !failed {
                DesktopLoadingRows(count: 3, style: .cards).accessibilityIdentifier("audit-detail-loading")
            } else {
                DesktopAuditStory(
                    record: record ?? DesktopAuditRecord(exchange: exchange, events: events), live: live?.shown(in: shown)
                ) {
                    if DesktopAuditFeed.isWaiting(shown), let id = shown.approval?.id,
                       let approval = store.approvals.answers.first(where: { $0.id == id }) {
                        Button("Review") { reviewing = approval }.buttonStyle(DesktopButtonStyle(primary: true))
                    }
                }
            }
        }
    }

    /// Opens the watch that fired; nothing for a firing that does not name one, or while watches are off.
    private func openWatch(_ id: String?) -> (() -> Void)? {
        guard let id, store.approvals.features.watches else { return nil }
        return { openedWatch = DesktopWatchSummary(id: id, title: "Watch") }
    }

    private var actions: some View {
        Menu {
            Button("Delete Conversation…", systemImage: "trash", role: .destructive) { confirmingDelete = true }
        } label: {
            DesktopMoreIcon()
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .disabled(deleting)
        .help("More")
        .accessibilityLabel("More")
        .accessibilityIdentifier("audit-actions")
    }

    private func delete() {
        guard let context, !deleting else { return }
        deleting = true
        deleteFailure = nil
        Task {
            deleteFailure = await Self.delete(conversation: exchange.conversationId, context: context)
            deleting = false
            if deleteFailure == nil { dismiss() }
        }
    }

    /// Deletes the whole conversation from Audit. Returns what to show when it is still there.
    static func delete(conversation: String, context: DesktopAPIContext) async -> String? {
        do {
            try await context.perform { api in
                try await DesktopApprovalCenter.privacy(api).deleteConversation(id: conversation)
            }
            return nil
        } catch {
            return DesktopPlainFailure.message(error, fallback: "This conversation could not be deleted. Try again.")
        }
    }

    /// What is followed: the running answer of the record, and how many attempts it has stored.
    private var following: DesktopAuditFollow? {
        guard let current = record?.exchange, current.status == .running else { return nil }
        return DesktopAuditFollow(taskId: current.taskId, stored: DesktopAuditLiveAttempt.stored(in: current))
    }

    /// Shows the attempt that is running for as long as the library tells of it. A library that keeps no such transcript
    /// answers that there is none, and the record then says what it always does.
    @MainActor private func follow() async {
        live = nil
        guard let context, let following else { return }
        repeat {
            let end = try? await context.perform { api in
                try await DesktopApprovalCenter.privacy(api).followLiveTranscript(taskId: following.taskId) { transcript in
                    live = DesktopAuditLiveAttempt(transcript: transcript, stored: following.stored)
                }
            }
            if Task.isCancelled { return }
            switch end {
            case .finished:
                reload += 1
                return
            case .unavailable:
                live = nil
                return
            case .closed, nil:
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
            }
        } while context.isCurrent
    }

    @MainActor private func refresh() async {
        guard let context else { return }
        failed = false
        let selected = exchange
        repeat {
            do {
                let current = try await context.perform { api in
                    try await DesktopAuditRecord.load(client: DesktopApprovalCenter.privacy(api), exchange: selected)
                }
                guard store.apiContext === context else { return }
                record = current
                let outcome = current.exchange.outcome
                guard phase == .active, current.exchange.status == .running || outcome == .needsReview || outcome == .ready else { return }
                try await Task.sleep(for: .seconds(outcome == .checking ? 2 : 5))
            } catch {
                if !Task.isCancelled, context.isCurrent { failed = true }
                return
            }
        } while !Task.isCancelled
    }
}
