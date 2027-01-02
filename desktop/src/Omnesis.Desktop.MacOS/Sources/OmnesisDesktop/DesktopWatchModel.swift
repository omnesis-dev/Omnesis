// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import Omnesis

/// One watch as its page reads it, with its latest matches, and what the owner does with it there.
@MainActor @Observable
final class DesktopWatchModel {
    enum Change: Equatable { case pause, restamp, remove, notify, destination, confirmTask, declineTask }

    static let step = 25
    /// The most matches the library lists at once.
    static let most = 200

    let watchId: String
    private(set) var page: WatchPage?
    private(set) var failure: String?
    private(set) var firings: [WatchFiringRecord]?
    private(set) var firingsFailure: String?
    private(set) var instructions: WatchInstructionsState?
    private(set) var instructionsFailure: String?
    private(set) var limit = step
    private(set) var loadingMore = false
    private(set) var working: Change?
    /// Why the last change did not go through.
    private(set) var changeFailure: String?
    private(set) var notice: String?
    /// The switch answers at once; the library's answer replaces it.
    private var notifying: Bool?

    init(watchId: String) {
        self.watchId = watchId
    }

    var notifies: Bool {
        notifying ?? (page?.definition?.reaction == "omnesis-notify")
    }

    var hasMore: Bool {
        (firings?.count ?? 0) >= limit && limit < Self.most
    }

    // MARK: Reading

    func load(_ context: DesktopAPIContext) async {
        async let page: Void = loadPage(context)
        async let firings: Void = loadFirings(context)
        _ = await (page, firings)
        // Only an assistant's watch has instructions.
        guard let current = self.page, DesktopWatchSummary(current).keeper != nil else { return }
        await read(context, "Its instructions could not be loaded.") {
            try await $0.fetchInstructions(watchId: self.watchId)
        } keep: {
            if let state = $0 { self.instructions = state }
            self.instructionsFailure = $1
        }
    }

    func loadPage(_ context: DesktopAPIContext) async {
        await read(context, "This watch could not be loaded. It may have been removed.") {
            try await $0.watchPage(watchId: self.watchId)
        } keep: {
            if let page = $0 { self.page = page }
            self.failure = $1
        }
    }

    func loadFirings(_ context: DesktopAPIContext) async {
        let limit = limit
        await read(context, "Its matches could not be loaded.") {
            try await $0.listFirings(watchId: self.watchId, limit: limit)
        } keep: {
            // A shorter list asked for before Show More would take back what it added.
            if let firings = $0, limit == self.limit { self.firings = firings }
            self.firingsFailure = $1
        }
    }

    func showMore(_ context: DesktopAPIContext) async {
        guard !loadingMore, hasMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        limit = min(Self.most, limit * 2)
        await loadFirings(context)
    }

    private func read<Value>(
        _ context: DesktopAPIContext, _ fallback: String, _ work: @escaping @MainActor (WatchesClient) async throws -> Value,
        keep: (Value?, String?) -> Void
    ) async {
        do {
            let value = try await context.perform { try await work(DesktopApprovalCenter.watches($0)) }
            keep(value, nil)
        } catch {
            guard !DesktopPlainFailure.isCancellation(error), context.isCurrent else { return }
            keep(nil, DesktopPlainFailure.message(error, fallback: fallback))
        }
    }

    // MARK: Changing

    func setPaused(_ paused: Bool, context: DesktopAPIContext) async throws {
        try await change(.pause, "This watch could not be changed.", context) { client in
            _ = try await client.setWatchPaused(paused, watchId: self.watchId)
        }
    }

    /// Accepts what changed under a watch that stopped for it, and lets it go on.
    func restamp(context: DesktopAPIContext) async throws {
        try await change(.restamp, "This watch could not be resumed.", context) { client in
            try await client.restampWatch(watchId: self.watchId)
        }
    }

    func remove(context: DesktopAPIContext) async throws {
        try await change(.remove, "This watch could not be removed.", context) { client in
            try await client.removeWatch(watchId: self.watchId)
        }
    }

    func setNotifies(_ notifies: Bool, context: DesktopAPIContext) async {
        guard working == nil else { return }
        notifying = notifies
        defer { notifying = nil }
        try? await change(.notify, "This could not be changed.", context) { client in
            try await client.setWatchNotifies(notifies, watchId: self.watchId)
        }
    }

    /// The watch's own destination and the connections that may ask about its matches, for the page that changes it.
    func destination(context: DesktopAPIContext) async -> WatchHookState? {
        try? await change(.destination, "Where its matches go could not be loaded.", context) { client in
            try await client.watchHookState(watchId: self.watchId)
        }
    }

    /// Names the task that was shown, so one confirmed meanwhile stays.
    func declineTask(_ hook: WatchHook, context: DesktopAPIContext) async throws {
        try await change(.declineTask, "This task could not be removed.", context) { client in
            try await client.removeWatchTask(watchId: self.watchId, awaitingHookId: hook.id)
        }
    }

    func confirmTask(
        _ shown: WatchHook, context: DesktopAPIContext, stepUp: @escaping GatewayStepUp.Confirm = DesktopStepUpBrowser.confirm
    ) async throws {
        let keeper = page?.delivery?.grantId
        try await change(.confirmTask, "This task could not be confirmed.", context) { client in
            let state = try await client.watchHookState(watchId: self.watchId)
            guard let hook = state.hook, hook.id == shown.id, hook.triggerId == shown.triggerId, hook.awaitingOwner else {
                self.notice = "This task changed or was already decided. Look at it again."
                throw CancellationError()
            }
            let ask = hook.askGrantId ?? keeper
            try await client.confirmWatchTask(
                watchId: self.watchId, askGrantId: state.askConnections.contains { $0.grantId == ask } ? ask : nil, stepUp: stepUp
            )
        }
    }

    /// Runs one change at a time, then reads the watch again. A refusal is kept for the page and thrown for the button.
    private func change<Value>(
        _ change: Change, _ fallback: String, _ context: DesktopAPIContext,
        _ work: @escaping @MainActor (WatchesClient) async throws -> Value
    ) async throws
        -> Value {
        guard working == nil else { throw CancellationError() }
        working = change
        changeFailure = nil
        notice = nil
        defer { working = nil }
        let value: Value
        do {
            value = try await context.perform { try await work(DesktopApprovalCenter.watches($0)) }
        } catch {
            if !DesktopPlainFailure.isCancellation(error) {
                changeFailure = DesktopStepUpMessage.watch(error) ?? DesktopPlainFailure.message(error, fallback: fallback)
            }
            await loadPage(context)
            throw error
        }
        // What was removed is not there to be read again.
        if change != .remove { await loadPage(context) }
        return value
    }
}

/// The words for where a watch's matches go, and for what became of one.
enum DesktopWatchWords {
    static func route(_ route: WatchRoute?, app: String) -> String {
        let host = route?.host ?? "its address"
        switch route?.kind {
        case "watch_hook":
            return hook(
                route?.format == "claude_task" ? "Matches go to this watch’s Claude task" : "Matches go to this watch’s webhook at \(host)",
                route
            )
        case "webhook": return hook("Matches go to the webhook at \(host)", route)
        case "hook": return hook("Matches go to the connection’s webhook at \(host)", route)
        case "stream":
            return route?.open == true ? "Matches go to \(app), which is connected now."
                : "Matches go to \(app). It is not connected now, so they wait until it is."
        case "poll": return "Matches wait until \(app) next checks for them."
        default:
            return "Nothing receives this watch’s matches: \(app) has not checked for them lately. Omnesis tells you each time it fires."
        }
    }

    private static func hook(_ sentence: String, _ route: WatchRoute?) -> String {
        route?.suspended == true ? sentence + ". It is suspended after a day of failed deliveries." : sentence + "."
    }

    static func status(_ firing: WatchFiringRecord, app: String) -> (DesktopStatusKind, String)? {
        if firing.forced { return (.off, "Test") }
        guard let delivery = firing.delivery else { return (.off, "Recorded only") }
        let receipt = firing.receipt
        switch receipt?.state {
        case "sending": return (.working, "Waiting for \(app)")
        case "delivered": return (.ready, "Received by \(app)" + at(receipt?.deliveredAt))
        case "handled": return (.ready, "\(app.prefix(1).uppercased())\(app.dropFirst()) asked Omnesis about it" + at(receipt?.handledAt))
        case "gave_up": return (.failed, "Gave up" + at(receipt?.gaveUpAt))
        case "no_route": return (.failed, "Nothing received it")
        default: break
        }
        if delivery.error != nil { return (.failed, "Not delivered") }
        if delivery.delivered == 0 { return (.off, "Not delivered") }
        return delivery.kind == "omnesis-notify" ? (.ready, "Notified you") : (.ready, "Sent to \(app)")
    }

    private static func at(_ milliseconds: Int64?) -> String {
        DesktopFriendlyDate.date(milliseconds: milliseconds).map { " at " + $0.formatted(date: .omitted, time: .shortened) } ?? ""
    }

    static func name(_ hook: WatchHook) -> String {
        hook.format == "claude_task" ? "Claude task \(hook.triggerId ?? "")".trimmingCharacters(in: .whitespaces)
            : "Webhook at \(hook.host ?? "its address")"
    }

    static func lastDelivery(_ hook: WatchHook) -> String {
        if let error = hook.lastError { return "Last error: \(error)" }
        return DesktopFriendlyDate.relative(hook.lastDeliveryAt).map { "Last delivery \($0)" } ?? "Nothing delivered yet"
    }
}

/// The matches of one day, newest first.
struct DesktopWatchDay: Identifiable {
    let id: Date
    let firings: [WatchFiringRecord]

    static func instant(_ firing: WatchFiringRecord) -> Date? {
        DesktopFriendlyDate.parse(firing.noticedAt ?? firing.firedAt)
    }

    static func days(_ firings: [WatchFiringRecord], calendar: Calendar = .current) -> [DesktopWatchDay] {
        Dictionary(grouping: firings) { calendar.startOfDay(for: instant($0) ?? .distantPast) }
            .map { DesktopWatchDay(id: $0, firings: $1) }.sorted { $0.id > $1.id }
    }
}
