// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One watch as its row and its page name it. The page starts with what the row, or another page that only
/// names the watch, already knew.
struct DesktopWatchSummary: Identifiable, Equatable {
    /// The assistant that keeps a watch. A watch without one only notifies the owner.
    struct Keeper: Equatable {
        let name: String
        var agent: PrivacyExternalAgent?
    }

    let id: String
    let title: String
    var request: String?
    /// The library's own word, or nothing until the watch has been read.
    var status = ""
    var pausedBy: String?
    var needsYou = false
    /// Whether it stopped because what it reads changed, rather than because checking it failed.
    var drifted = false
    var matches = 0
    var keeper: Keeper?

    init(id: String, title: String) {
        self.id = id
        self.title = title
    }

    init(_ watch: WatchRecord) {
        self.init(id: watch.id, title: Self.title(watch.label, watch.name))
        request = watch.request
        status = watch.status
        pausedBy = watch.pausedBy
        needsYou = watch.awaitingTaskConfirmation == true || watch.instructionsChange != nil
        drifted = isDriftedWatch(status: watch.status, stoppedCause: watch.stoppedCause, note: watch.note)
        matches = watch.firings
        keeper = Self.keeper(watch.externalAgent, watch.disclosure)
    }

    init(_ watch: WatchPage) {
        self.init(id: watch.id, title: Self.title(watch.label ?? watch.definition?.label, watch.name))
        request = watch.request ?? watch.definition?.request
        status = watch.status
        pausedBy = watch.pausedBy
        needsYou = watch.awaitingTaskConfirmation == true
        drifted = isDriftedWatch(status: watch.status, stoppedCause: watch.stoppedCause, note: watch.note)
        keeper = Self.keeper(watch.externalAgent, watch.disclosure)
    }

    private static func title(_ label: String?, _ name: String) -> String {
        let label = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return label.isEmpty ? name : label
    }

    private static func keeper(_ agent: PrivacyExternalAgent?, _ disclosure: WatchDisclosure?) -> Keeper? {
        if let agent { return Keeper(name: agent.displayName, agent: agent) }
        return disclosure?.integrationName.map { Keeper(name: $0) }
    }

    @MainActor var art: DesktopIdentityArt {
        guard let keeper else { return DesktopIdentityArt(symbol: "bell") }
        return keeper.agent.map { DesktopAssistantBrand.art(for: $0) } ?? DesktopAssistantBrand.art(for: keeper.name)
    }

    /// Whether the owner can pause it, or let it go on. One that Omnesis stopped has to be repaired first.
    func offersPause(_ features: DesktopApprovalFeatures) -> Bool {
        features.capabilities?.supportsWatchOwnerPause == true && (status == "active" || (status == "paused" && pausedBy != nil))
    }

    /// Whether Omnesis itself stopped it. A library that lets nobody pause a watch from an app does not say who did.
    func stopped(_ features: DesktopApprovalFeatures) -> Bool {
        features.capabilities?.supportsWatchOwnerPause == true && status == "paused" && pausedBy == nil
    }

    /// A watch that runs needs no word for it.
    func badge(_ features: DesktopApprovalFeatures) -> (DesktopStatusKind, String)? {
        if needsYou || (drifted && stopped(features)) { return (.attention, "Needs you") }
        switch status {
        case "active", "": return nil
        case "paused":
            if stopped(features) { return (.failed, "Stopped") }
            switch pausedBy {
            case nil: return (.paused, "Paused")
            case "owner": return (.paused, "Paused by you")
            default: return (.paused, "Paused by \(keeper?.name ?? "its assistant")")
            }
        case "retired": return (.off, "Finished")
        default: return (.working, "Being prepared")
        }
    }

    /// What was asked for, when the title says something else.
    var asked: String? {
        guard let request, !request.isEmpty, request != title else { return nil }
        return request
    }

    /// Who keeps it, and how often it matched.
    var found: String {
        let count = matches == 0 ? "No matches yet" : matches == 1 ? "1 match" : "\(matches.formatted()) matches"
        return [keeper?.name, count].compactMap(\.self).joined(separator: " · ")
    }

    static func removalTitle(_ title: String) -> String {
        "Remove “\(title)”?"
    }

    static let removalMessage = "It stops watching, and any app it worked for can no longer ask about what it found. "
        + "The matches it recorded are deleted; what was already shared stays on record. This can’t be undone."
}

/// The watches of the library, and what the owner does with one from its row.
@MainActor @Observable
final class DesktopWatchList {
    private(set) var watches: [DesktopWatchSummary]?
    private(set) var failure: String?
    /// Why the last change did not go through.
    private(set) var changeFailure: String?
    /// The watch being changed, and the word for what happens to it.
    private(set) var working: (id: String, label: String)?
    private var library: UInt64?

    func load(_ context: DesktopAPIContext) async {
        if library != context.id {
            library = context.id
            watches = nil
            failure = nil
            changeFailure = nil
        }
        do {
            watches = try await context.perform { try await DesktopApprovalCenter.watches($0).listWatches() }.map(DesktopWatchSummary.init)
            failure = nil
        } catch {
            guard !DesktopPlainFailure.isCancellation(error), context.isCurrent else { return }
            failure = DesktopPlainFailure.message(error, fallback: "Your watches could not be loaded.")
        }
    }

    func setPaused(_ paused: Bool, _ watch: DesktopWatchSummary, context: DesktopAPIContext) async {
        await change(watch, paused ? "Pausing…" : "Resuming…", "This watch could not be changed.", context) {
            _ = try await $0.setWatchPaused(paused, watchId: watch.id)
        }
    }

    func remove(_ watch: DesktopWatchSummary, context: DesktopAPIContext) async {
        await change(watch, "Removing…", "This watch could not be removed.", context) {
            try await $0.removeWatch(watchId: watch.id)
        }
    }

    private func change(
        _ watch: DesktopWatchSummary, _ label: String, _ fallback: String, _ context: DesktopAPIContext,
        _ work: @escaping @MainActor (WatchesClient) async throws -> Void
    ) async {
        guard working == nil else { return }
        working = (watch.id, label)
        changeFailure = nil
        defer { working = nil }
        do {
            try await context.perform { try await work(DesktopApprovalCenter.watches($0)) }
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            changeFailure = DesktopPlainFailure.message(error, fallback: fallback)
        }
        await load(context)
    }
}

/// Everything assistants keep an eye on in the library.
struct DesktopWatchesView: View {
    @Environment(DesktopStore.self) private var store
    @State private var list = DesktopWatchList()
    @State private var opened: DesktopWatchSummary?
    @State private var removing: DesktopWatchSummary?
    @State private var openedAnswer: PrivacyApprovalSummary?
    @State private var openedConnection: AccessPendingRequest?
    @State private var openedWatch: DesktopWatchDecision?

    var body: some View {
        DesktopPage(title: "Watches", subtitle: "What your assistants keep an eye on in your library.") {
            if let failure = list.changeFailure, failure != list.failure {
                DesktopInlineFailure(message: failure).accessibilityIdentifier("watches-change-failure")
            }
            if let failure = list.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again", retry: reload).accessibilityIdentifier("watches-failure")
            }
            DesktopApprovalsSection(openedAnswer: $openedAnswer, openedConnection: $openedConnection, openedWatch: $openedWatch)
            if let watches = list.watches { rows(watches) } else if list.failure == nil { DesktopLoadingRows(count: 4) }
        }
        .desktopPage(item: $opened) { DesktopWatchView(watch: $0).environment(store) }
        // The page of a watch may have paused or removed it.
        .onChange(of: opened) { _, watch in if watch == nil { reload() } }
        .desktopDecidesApprovals(
            answer: $openedAnswer, connection: $openedConnection, watch: $openedWatch, context: store.apiContext
        )
        .confirmationDialog(
            removing.map { DesktopWatchSummary.removalTitle($0.title) } ?? "",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible,
            presenting: removing
        ) { watch in
            Button("Remove Watch", role: .destructive) { store.apiContext?.run { await list.remove(watch, context: $0) } }
                .accessibilityIdentifier("watch-remove-confirm")
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(DesktopWatchSummary.removalMessage)
        }
        .task(id: store.apiContextEpoch) {
            guard let context = store.apiContext else { return }
            while !Task.isCancelled, context.isCurrent {
                await list.load(context)
                do { try await Task.sleep(for: .seconds(15)) } catch { break }
            }
        }
    }

    @ViewBuilder
    private func rows(_ watches: [DesktopWatchSummary]) -> some View {
        let current = watches.filter { $0.status != "retired" }
        let finished = watches.filter { $0.status == "retired" }
        if watches.isEmpty {
            DesktopEmptyState(
                symbol: "eye", title: "No watches yet",
                message: "Ask an assistant to keep an eye on something, and its watch shows here."
            ).accessibilityIdentifier("watches-none")
        }
        if !current.isEmpty {
            DesktopRowList(items: current, row: row).accessibilityIdentifier("watches-current")
        }
        if !finished.isEmpty {
            DesktopSection(title: "Finished") { DesktopRowList(items: finished, row: row) }.accessibilityIdentifier("watches-finished")
        }
    }

    private func row(_ watch: DesktopWatchSummary) -> some View {
        let features = store.approvals.features
        let working = list.working.flatMap { $0.id == watch.id ? $0.label : nil }
        return DesktopListRow(
            title: watch.title, detail: watch.asked ?? watch.found, moreDetail: watch.asked == nil ? nil : watch.found, art: watch.art,
            status: working.map { (.working, $0) } ?? watch.badge(features),
            action: { opened = watch }
        ) {
            DesktopRowMenu(label: "Actions for the watch \(watch.title)") {
                if watch.offersPause(features) {
                    let runs = watch.status == "active"
                    Button(runs ? "Pause" : "Resume", systemImage: runs ? "pause" : "play") {
                        store.apiContext?.run { await list.setPaused(runs, watch, context: $0) }
                    }
                    Divider()
                }
                Button("Remove…", systemImage: "trash", role: .destructive) { removing = watch }
            }
            .disabled(list.working != nil)
        }
        .accessibilityIdentifier("watch-\(watch.id)")
    }

    private func reload() {
        store.apiContext?.run { await list.load($0) }
    }
}
