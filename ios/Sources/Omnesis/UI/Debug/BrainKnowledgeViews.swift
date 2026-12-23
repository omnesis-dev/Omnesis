// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The kinds of page the Brain keeps, as the owner reads them.
private enum PageKind: String, CaseIterable {
    case root, wiki, loop
    case documentNote = "doc_annotation"
    case personNote = "person_annotation"
    case observation

    var label: String {
        switch self {
        case .root: DebugText.kindRoot
        case .wiki: DebugText.kindWiki
        case .loop: DebugText.kindLoop
        case .documentNote: DebugText.kindDocNote
        case .personNote: DebugText.kindPersonNote
        case .observation: DebugText.observations
        }
    }

    static func label(_ kind: String) -> String {
        PageKind(rawValue: kind)?.label ?? DebugFormat.humanized(kind)
    }

    /// What a connected item opens: the document it stands for, or its own page. Nil for an item that has neither.
    static func route(_ id: String, kind: String? = nil) -> DebugRoute? {
        let source = "source:"
        if id.hasPrefix(source) { return .document(String(id.dropFirst(source.count)), title: nil) }
        return kind.map { PageKind(rawValue: $0) == nil } == true ? nil : .page(id)
    }
}

/// A label and a value that opens something.
private struct FactLink: View {
    let label: String
    let value: String
    let route: DebugRoute?

    var body: some View {
        if let route {
            DebugLink(route: route) {
                Fact(label, value, tint: Theme.accent).frame(minHeight: 44).contentShape(.rect)
            }
        } else {
            Fact(label, value)
        }
    }
}

struct BrainKnowledgeView: View {
    @Environment(AppStore.self) private var store
    @State var items = DebugPager<Knowledge.Item>()
    @State private var kind: String?
    @State private var text = ""
    @State private var onlyReview = false

    var body: some View {
        DebugScreen(title: DebugText.knowledge, refresh: { await items.reload(fetch) }, content: {
            Choices(
                options: [(nil, DebugText.allKinds)] + PageKind.allCases.map { ($0.rawValue, $0.label) },
                selection: $kind
            )
            Choices(options: [(false, DebugText.allStatuses), (true, DebugText.needsReview)], selection: $onlyReview)
            FilterField(label: DebugText.searchEntries, text: $text)
            DebugPaged(
                pager: items,
                what: "load what the Brain knows",
                shown: { $0.matching(text, onlyReview: onlyReview) },
                fetch: fetch,
                row: row
            )
        })
        .loadOnce(items) { await items.reload(fetch) }
        .onChange(of: kind) { Task { await items.reload(clear: true, fetch) } }
    }

    private func row(_ item: Knowledge.Item) -> some View {
        DebugLink(route: .page(item.id)) {
            DebugCard {
                CardTitle(item.title.filled ?? item.id, chevron: true) {
                    if KnowledgeText.needsReview(item.validity) { TonePill(DebugText.needsReview, .warn) }
                }
                if let text = item.plainText.filled { Secondary(text).lineLimit(3) }
                Secondary("\(PageKind.label(item.kind)) · \(DebugFormat.instant(item.updatedAt))")
            }
        }
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Knowledge.Item> {
        try await store.debug { try await $0.knowledge(kind: kind, cursor: cursor) }
    }
}

/// One page the Brain keeps, with its claims, what it is connected to and how it changed.
struct KnowledgePageView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var page = DebugLoader<Knowledge.Node>()
    @State var connections = DebugPager<KnowledgeConnection>()
    @State var history = DebugLoader<[Knowledge.Revision]>()

    var body: some View {
        DebugScreen(title: page.value.map { PageKind.label($0.kind) } ?? DebugText.knowledge, refresh: load) {
            DebugLoaded(load: page, what: "load this page", retry: load, content: {
                if let page = page.value { content(page) }
            })
        }
        .loadOnce(page, load)
    }

    private func load() async {
        async let page: Void = page.load { try await store.debug { try await $0.knowledgeNode(id: id) } }
        async let connected: Void = connections.reload(fetchConnections)
        async let revisions: Void = loadHistory()
        _ = await (page, connected, revisions)
    }

    private func loadHistory() async {
        await history.load { try await store.debug { try await $0.knowledgeHistory(id: id) } }
    }

    private func fetchConnections(_ cursor: String?) async throws -> DebugListPage<KnowledgeConnection> {
        try await store.debug { try await $0.knowledgeConnections(id: id, cursor: cursor) }
    }

    @ViewBuilder
    private func content(_ page: Knowledge.Node) -> some View {
        SectionTitle(page.title.filled ?? page.id)
        if KnowledgeText.needsReview(page.validity) { Notice(DebugText.staleBody, tint: Theme.warning) }
        if let text = KnowledgeText.withoutClaimTags(page.markdown).filled ?? page.plainText.filled {
            MarkdownView(text: text)
        }
        DebugCard {
            Fact(DebugText.updated, DebugFormat.instant(page.updatedAt))
            Fact(DebugText.created, DebugFormat.instant(page.createdAt))
        }
        if !page.claims.isEmpty {
            DebugCard {
                Disclosure("\(DebugText.claims) · \(DebugFormat.number(page.claims.count))") {
                    ForEach(Array(page.claims.enumerated()), id: \.offset) { _, claim in
                        BodyText(claim.text)
                        verification(claim.verification)
                    }
                }
            }
        }
        SectionTitle(DebugText.connections)
        connectionList
        SectionTitle(DebugText.history)
        DebugLoaded(load: history, what: "load the history", retry: loadHistory, content: {
            ForEach(history.value ?? [], id: \.revision) { revision in
                DebugCard {
                    Disclosure(DebugText.revisionN(DebugFormat.number(revision.revision))) { BodyText(revision.plainText) }
                    Secondary(DebugFormat.instant(revision.createdAt))
                }
            }
        })
    }

    private var connectionList: some View {
        DebugLoaded(load: connections, what: "load the connections", retry: { await connections.reload(fetchConnections) }, content: {
            if connections.items.isEmpty { EmptyNote(DebugText.noConnections) }
            connectionCard(DebugText.refsFrom, connections.items.filter { $0.direction == "outgoing" })
            connectionCard(DebugText.refsTo, connections.items.filter { $0.direction != "outgoing" })
            LoadMoreButton(pager: connections, fetch: fetchConnections)
        })
    }

    @ViewBuilder
    private func connectionCard(_ title: String, _ connections: [KnowledgeConnection]) -> some View {
        if !connections.isEmpty {
            DebugCard {
                Secondary(title)
                ForEach(connections) { connection in
                    FactLink(
                        label: DebugFormat.humanized(connection.relationship),
                        value: connection.node.title?.filled ?? connection.node.id,
                        route: PageKind.route(connection.node.id, kind: connection.node.kind)
                    )
                }
            }
        }
    }

    @ViewBuilder
    private func verification(_ verification: String) -> some View {
        switch verification {
        case "": EmptyView()
        case "verified": TonePill(DebugText.verified, .good)
        case "unverified": TonePill(DebugText.unverified, .neutral)
        case "rejected": TonePill(DebugText.rejected, .bad)
        default: TonePill(DebugFormat.humanized(verification), .neutral)
        }
    }
}

struct BrainObservationsView: View {
    @Environment(AppStore.self) private var store
    @State var items = DebugPager<Brain.Observation>()
    /// Nil shows every state.
    @State private var state: String? = "open"

    var body: some View {
        DebugScreen(title: DebugText.observations, refresh: { await items.reload(fetch) }, content: {
            Choices(
                options: [
                    ("open", DebugText.obsOpen), ("shipped", DebugText.obsShipped),
                    ("dropped", DebugText.obsDropped), (nil, DebugText.allStatuses),
                ],
                selection: $state
            )
            DebugCard {
                LinkRow(title: DebugText.morningBrief, route: .morningBrief)
                LinkRow(title: DebugText.wouldPush, route: .wouldPush)
            }
            DebugPaged(pager: items, what: "load the observations", fetch: fetch) { observation in
                DebugLink(route: .observation(observation.id)) {
                    DebugCard {
                        CardTitle(observation.summary, chevron: true) { observation.pill }
                        Secondary(DebugFormat.instant(observation.createdAt))
                    }
                }
            }
        })
        .loadOnce(items) { await items.reload(fetch) }
        .onChange(of: state) { Task { await items.reload(clear: true, fetch) } }
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Brain.Observation> {
        try await store.debug { try await $0.brainObservations(state: state, cursor: cursor) }
    }
}

extension Brain.Observation {
    var pill: TonePill {
        Self.pill(state)
    }

    static func pill(_ state: String) -> TonePill {
        switch state {
        case "live": TonePill(DebugText.obsLive, .active)
        case "held": TonePill(DebugText.obsHeld, .warn)
        case "shipped": TonePill(DebugText.obsShipped, .good)
        case "dropped": TonePill(DebugText.obsDropped, .neutral)
        default: TonePill(DebugFormat.humanized(state), .neutral)
        }
    }
}

struct BrainObservationView: View {
    /// The top of the scale each of these judgements is made on.
    private static let consequenceLevels = 4
    private static let timingLevels = 3

    @Environment(AppStore.self) private var store
    let id: String
    @State var detail = DebugLoader<Brain.ObservationDetail>()

    var body: some View {
        DebugScreen(title: DebugText.observations, refresh: load) {
            DebugLoaded(load: detail, what: "load this observation", retry: load, content: {
                if let value = detail.value {
                    facts(value.observation)
                    tasks(value.relatedLoops)
                    if !value.decisions.isEmpty {
                        SectionTitle(DebugText.decisions)
                        ForEach(value.decisions) { decision in DebugCard { DecisionBody(decision: decision) } }
                    }
                }
            })
        }
        .loadOnce(detail, load)
    }

    private func load() async {
        await detail.load { try await store.debug { try await $0.brainObservation(id: id) } }
    }

    private func facts(_ observation: Brain.Observation) -> some View {
        DebugCard {
            CardTitle(observation.summary) { observation.pill }
            if let reason = observation.closeReason?.filled { Fact(DebugText.reason, DebugFormat.humanized(reason)) }
            if let why = observation.why?.filled {
                Secondary(DebugText.why)
                BodyText(why)
            }
            if let consequence = observation.scores?.consequence {
                Fact(DebugText.consequence, level(consequence, of: Self.consequenceLevels))
            }
            if let timing = observation.scores?.timing { Fact(DebugText.timing, level(timing, of: Self.timingLevels)) }
            if let known = observation.scores?.alreadyKnown { Fact(DebugText.alreadyKnown, DebugFormat.percent(known)) }
            if let until = observation.relevantUntil { Fact(DebugText.relevantUntil, DebugFormat.instant(until)) }
            Fact(DebugText.created, DebugFormat.instant(observation.createdAt))
        }
    }

    @ViewBuilder
    private func tasks(_ tasks: [Brain.RelatedTask]) -> some View {
        if !tasks.isEmpty {
            DebugCard {
                Secondary(DebugText.relatedLoops)
                ForEach(tasks, id: \.id) { task in
                    // A task that no longer exists comes back without a title.
                    FactLink(
                        label: DebugFormat.humanized(task.state ?? ""),
                        value: task.title ?? task.id,
                        route: task.title == nil ? nil : .task(task.id)
                    )
                }
            }
        }
    }

    private func level(_ level: Double, of top: Int) -> String {
        DebugText.ofLimit(DebugFormat.decimal(level), DebugFormat.number(top))
    }
}

/// The work of keeping the pages current: what waits, and the batches it was done in.
struct BrainMaintenanceView: View {
    private static let tiers = ["immediate", "soon", "routine"]
    private static let reasons = ["change", "discovery", "review", "root", "upgrade"]

    @Environment(AppStore.self) private var store
    @State var status = DebugLoader<Knowledge.Status>()
    @State var batches = DebugPager<Knowledge.Batch>()
    @State private var tier: String?
    @State private var reason: String?

    var body: some View {
        DebugScreen(title: DebugText.maintenance, refresh: load) {
            if let waiting = status.value?.work.waiting {
                DebugCard {
                    CardTitle(DebugText.pendingWork) { BodyText(DebugFormat.number(waiting.reduce(0) { $0 + $1.count })) }
                    ForEach(Array(waiting.enumerated()), id: \.offset) { _, work in
                        Fact("\(tierText(work.tier)) · \(reasonText(work.reason))", DebugFormat.number(work.count))
                    }
                }
            }
            SectionTitle(DebugText.batches)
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
        .onChange(of: [tier, reason]) { Task { await batches.reload(clear: true, fetch) } }
    }

    private func load() async {
        async let counts: Void = status.load { try await store.debug { try await $0.knowledgeStatus() } }
        async let list: Void = batches.reload(fetch)
        _ = await (counts, list)
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Knowledge.Batch> {
        try await store.debug { try await $0.knowledgeBatches(tier: tier, reason: reason, cursor: cursor) }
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
        if let decisions = batch.decisions?.items, !decisions.isEmpty {
            SectionTitle(DebugText.decisions)
            ForEach(decisions) { DecisionCard(decision: $0) }
        }
    }
}

struct BrainDecisionsView: View {
    @Environment(AppStore.self) private var store
    @State var items = DebugPager<Brain.Decision>()

    var body: some View {
        DebugScreen(title: DebugText.decisions, refresh: { await items.reload(fetch) }, content: {
            DebugPaged(pager: items, what: "load the decisions", fetch: fetch) { DecisionCard(decision: $0) }
        })
        .loadOnce(items) { await items.reload(fetch) }
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Brain.Decision> {
        try await store.debug { try await $0.knowledgeDecisions(cursor: cursor) }
    }
}

struct BrainDecisionView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var decision = DebugLoader<Brain.Decision>()

    var body: some View {
        DebugScreen(title: DebugText.decisions, refresh: load) {
            DebugLoaded(load: decision, what: "load this decision", retry: load, content: {
                if let decision = decision.value {
                    DebugCard { DecisionBody(decision: decision) }
                    if let run = decision.runId { DebugCard { LinkRow(title: DebugText.runs, route: .run(run)) } }
                }
            })
        }
        .loadOnce(decision, load)
    }

    private func load() async {
        await decision.load { try await store.debug { try await $0.knowledgeDecision(id: id) } }
    }
}
#endif
