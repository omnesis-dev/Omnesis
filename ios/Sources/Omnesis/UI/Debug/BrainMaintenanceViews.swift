// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The work of keeping the pages current: what waits, and the batches it was done in.
struct BrainMaintenanceView: View {
    private static let tiers = ["immediate", "soon", "routine"]
    private static let reasons = ["change", "discovery", "review", "root", "upgrade"]

    @Environment(AppStore.self) private var store
    @State var status = DebugLoader<Knowledge.Status>()
    @State var batches = DebugPager<Knowledge.Batch>()
    @State var progress = "all"
    @State var tier: String?
    @State var reason: String?

    var body: some View {
        DebugScreen(title: DebugText.maintenance, refresh: load) {
            if let waiting = status.value?.work.waiting {
                DebugCard {
                    CardTitle(DebugText.pendingWork) { BodyText(DebugFormat.number(waiting.reduce(0) { $0 + $1.count })) }
                    ForEach(Array(waiting.enumerated()), id: \.offset) { _, work in
                        FactLink(label: work.title, value: DebugFormat.number(work.count), route: .pendingWork(work))
                        Secondary(work.waitsFor)
                    }
                }
            }
            SectionTitle(DebugText.batches)
            Choices(
                options: [("all", DebugText.all), ("active", DebugText.active), ("history", DebugText.history)],
                selection: $progress
            )
            Choices(options: [(nil, DebugText.allTiers)] + Self.tiers.map { ($0, tierText($0)) }, selection: $tier)
            Choices(options: [(nil, DebugText.allReasons)] + Self.reasons.map { ($0, reasonText($0)) }, selection: $reason)
            DebugPaged(pager: batches, what: "load the maintenance work", fetch: fetch) { batch in
                DebugLink(route: .batch(batch.id)) {
                    DebugCard {
                        CardTitle(batch.title, chevron: true) { batch.pill }
                        Secondary("\(tierText(batch.tier)) · \(DebugFormat.instant(batch.finishedAt ?? batch.createdAt))")
                    }
                }
            }
        }
        .loadOnce(batches, load)
        .onChange(of: [progress, tier, reason]) { Task { await batches.reload(clear: true, fetch) } }
    }

    private func load() async {
        async let counts: Void = status.load { try await store.debug { try await $0.knowledgeStatus() } }
        async let list: Void = batches.reload(fetch)
        _ = await (counts, list)
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Knowledge.Batch> {
        try await store.debug { try await $0.knowledgeBatches(status: progress, tier: tier, reason: reason, cursor: cursor) }
    }
}

private func tierText(_ tier: String) -> String {
    switch tier {
    case "immediate": DebugText.tierImmediate
    case "soon": DebugText.tierSoon
    case "routine": DebugText.tierRoutine
    default: DebugFormat.humanized(tier)
    }
}

private func reasonText(_ reason: String) -> String {
    switch reason {
    case "change": DebugText.reasonChange
    case "discovery": DebugText.reasonDiscovery
    case "review": DebugText.reasonReview
    case "root": DebugText.reasonRoot
    case "upgrade": DebugText.reasonUpgrade
    default: DebugFormat.humanized(reason)
    }
}

extension Knowledge.Work {
    var title: String {
        "\(tierText(tier)) · \(reasonText(reason))"
    }

    var readinessText: String {
        switch readiness {
        case nil: DebugText.scheduled
        case "pending_content": DebugText.awaitingContent
        case "derivation": DebugText.processing
        case "awaiting_urgency": DebugText.awaitingUrgency
        // Any other code is the reason the last attempt gave.
        default: DebugText.awaitingRetry
        }
    }

    fileprivate var waitsFor: String {
        guard nextDueAt?.date != nil else { return readinessText }
        return "\(readinessText) · \(DebugText.eligible(DebugFormat.instant(nextDueAt)))"
    }
}

/// What is inside one group of the work waiting for maintenance.
struct PendingWorkView: View {
    @Environment(AppStore.self) private var store
    let group: Knowledge.Work
    @State var items = DebugPager<Knowledge.Pending>()

    var body: some View {
        DebugScreen(title: DebugText.pendingWork, refresh: { await items.reload(fetch) }, content: {
            SectionTitle(group.title)
            Secondary(group.readinessText)
            DebugPaged(pager: items, what: "load the waiting work", empty: DebugText.pendingEmpty, fetch: fetch, row: row)
        })
        .loadOnce(items) { await items.reload(fetch) }
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Knowledge.Pending> {
        try await store.debug { try await $0.pendingWork(group, cursor: cursor) }
    }

    private func row(_ work: Knowledge.Pending) -> some View {
        DebugCard {
            // Nothing opens for a subject the gateway no longer names.
            if let title = work.subjectRef?.title?.filled, let route = PageKind.route(work.nodeId) {
                LinkRow(title: title, route: route)
            } else {
                CardTitle(DebugText.unknown)
            }
            Secondary(DebugText.eligible(DebugFormat.instant(work.dueAt)))
            ForEach(work.decisions.items) { DecisionBody(decision: $0) }
            if work.decisions.items.isEmpty { Secondary(DebugText.noJudgement) }
            if work.decisions.truncated { Secondary(DebugText.moreChecks) }
        }
    }
}

extension Knowledge.Batch {
    fileprivate var title: String {
        reasons.map(reasonText).joined(separator: ", ").filled ?? id
    }

    fileprivate var pill: TonePill {
        switch status {
        case "completed": TonePill(DebugText.completed, .good)
        case "failed": TonePill(DebugText.failed, .bad)
        case "running": TonePill(DebugText.stateRunning, .active)
        default: TonePill(DebugFormat.humanized(status), .neutral)
        }
    }
}

struct BrainBatchView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var batch = DebugLoader<Knowledge.Batch>()

    var body: some View {
        DebugScreen(title: DebugText.maintenance, refresh: load) {
            DebugLoaded(load: batch, what: "load this batch", retry: load, content: {
                if let batch = batch.value { content(batch) }
            })
        }
        .loadOnce(batch, load)
    }

    private func load() async {
        await batch.load { try await store.debug { try await $0.knowledgeBatch(id: id) } }
    }

    @ViewBuilder
    private func content(_ batch: Knowledge.Batch) -> some View {
        DebugCard {
            CardTitle(batch.title) { batch.pill }
            Fact(DebugText.tier, tierText(batch.tier))
            Fact(DebugText.created, DebugFormat.instant(batch.createdAt))
            if let finished = batch.finishedAt { Fact(DebugText.finished, DebugFormat.instant(finished)) }
            if let run = batch.runId { LinkRow(title: DebugText.runs, route: .run(run)) }
        }
        if !batch.frontier.isEmpty {
            DebugCard {
                CardTitle(DebugText.items) { BodyText(DebugFormat.number(batch.frontier.count)) }
                ForEach(batch.frontier, id: \.nodeId) { item in
                    FactLink(label: DebugFormat.humanized(item.status), value: item.nodeId, route: PageKind.route(item.nodeId))
                }
            }
        }
        if !batch.decisions.items.isEmpty {
            SectionTitle(DebugText.decisions)
            ForEach(batch.decisions.items) { DecisionCard(decision: $0) }
            if batch.decisions.truncated { Secondary(DebugText.moreChecks) }
        }
    }
}
#endif
