// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The kinds of page the Brain keeps, as the owner reads them.
enum PageKind: String, CaseIterable {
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
        guard let kind else { return .page(id) }
        return PageKind(rawValue: kind).map { $0 == .loop ? .brainTask(id) : .page(id) }
    }

    /// The states the gateway can narrow this kind by. None for pages, which have no state.
    var states: [String] {
        switch self {
        case .loop: ["active", "resolved", "retired", "open", "snoozed", "done", "dismissed", "decayed", "deleted"]
        case .observation: ["open", "live", "held", "shipped", "dropped"]
        default: []
        }
    }
}

/// A label and a value that opens something.
struct FactLink: View {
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
    @State var kind: String?
    @State var text = ""
    @State var onlyReview = false
    @State var status: String?
    @State var sort = TaskSort.updated

    private var states: [String] {
        kind.flatMap(PageKind.init(rawValue:))?.states ?? []
    }

    private var listsTasks: Bool {
        kind == PageKind.loop.rawValue
    }

    /// Each kind has states of its own, so the one asked for goes with the kind it was chosen under.
    private var chosenKind: Binding<String?> {
        Binding { kind } set: { kind = $0
            status = nil
        }
    }

    var body: some View {
        DebugScreen(title: DebugText.knowledge, refresh: { await items.reload(fetch) }, content: {
            Choices(
                options: [(nil, DebugText.allKinds)] + PageKind.allCases.map { ($0.rawValue, $0.label) },
                selection: chosenKind
            )
            if states.isEmpty {
                Choices(options: [(false, DebugText.allStatuses), (true, DebugText.needsReview)], selection: $onlyReview)
            } else {
                Choices(options: [(nil, DebugText.allStatuses)] + states.map { ($0, StateText.label($0)) }, selection: $status)
            }
            if listsTasks {
                Choices(
                    options: [
                        (.updated, DebugText.sortUpdated), (.deadline, DebugText.sortDeadline),
                        (.importance, DebugText.sortImportance),
                    ],
                    selection: $sort
                )
            }
            FilterField(label: DebugText.searchEntries, text: $text)
            DebugPaged(
                pager: items,
                what: "load what the Brain knows",
                shown: shown,
                fetch: fetch,
                row: row
            )
        })
        .loadOnce(items) { await items.reload(fetch) }
        .onChange(of: [kind, status]) { Task { await items.reload(clear: true, fetch) } }
    }

    private func shown(_ items: [Knowledge.Item]) -> [Knowledge.Item] {
        // Tasks and observations are narrowed by their state instead.
        let matching = items.matching(text, onlyReview: onlyReview && states.isEmpty)
        return listsTasks ? matching.ordered(by: sort) : matching
    }

    private func row(_ item: Knowledge.Item) -> some View {
        DebugLink(route: item.route) {
            DebugCard {
                CardTitle(item.title.filled ?? item.id, chevron: true) {
                    if KnowledgeText.needsReview(item.validity) {
                        TonePill(DebugText.needsReview, .warn)
                    } else if item.isRetired {
                        TonePill(DebugText.statusRetired, .neutral)
                    } else if let state = item.state {
                        StateText.pill(state)
                    }
                }
                if let text = item.plainText.filled { Secondary(text).lineLimit(3) }
                if let deadline = item.deadline { Secondary("\(DebugText.kindDeadline): \(deadline.label)") }
                Secondary("\(PageKind.label(item.kind)) · \(DebugFormat.instant(item.updatedAt))")
            }
        }
    }

    private func fetch(_ cursor: String?) async throws -> DebugListPage<Knowledge.Item> {
        try await store.debug { try await $0.knowledge(kind: kind, status: status, cursor: cursor) }
    }
}

extension Knowledge.Item {
    var isRetired: Bool {
        libraryType == "retired-loop"
    }

    fileprivate var route: DebugRoute {
        if isRetired { return .retiredTask(id) }
        return switch PageKind(rawValue: kind) {
        case .loop: .brainTask(id)
        case .observation: .observation(id)
        default: .page(id)
        }
    }
}

extension BrainDeadline {
    var label: String {
        [due, note].compactMap(\.self).joined(separator: " · ").filled ?? DebugFormat.missing
    }

    private var due: String? {
        if kind == "any_time" { return DebugText.deadlineAny }
        guard let day = day.map(DebugFormat.day) else { return nil }
        return switch kind {
        case "by": DebugText.deadlineBy(day)
        case "on_day": DebugText.deadlineOn(day)
        case "approximate": DebugText.deadlineAround(day)
        default: day
        }
    }
}

/// The words for the state of a task or an observation.
enum StateText {
    static func label(_ state: String) -> String {
        switch state {
        case "active": DebugText.active
        case "resolved": DebugText.statusResolved
        case "retired": DebugText.statusRetired
        case "open": DebugText.obsOpen
        case "snoozed": DebugText.statusSnoozed
        case "done": DebugText.statusDone
        case "dismissed": DebugText.statusDismissed
        case "decayed": DebugText.statusDecayed
        case "deleted": DebugText.statusDeleted
        case "live": DebugText.obsLive
        case "held": DebugText.obsHeld
        case "shipped": DebugText.obsShipped
        case "dropped": DebugText.obsDropped
        default: DebugFormat.humanized(state)
        }
    }

    @MainActor
    static func pill(_ state: String) -> TonePill {
        let tone: Tone = switch state {
        case "open", "live": .active
        case "held": .warn
        case "done", "shipped": .good
        default: .neutral
        }
        return TonePill(label(state), tone)
    }
}

/// Text as it reads, or exactly as it is kept.
struct ReadableOrRaw: View {
    @Binding var raw: Bool

    var body: some View {
        Choices(options: [(false, DebugText.readable), (true, DebugText.rawText)], selection: $raw)
    }
}

/// One page the Brain keeps, with its claims, what it is connected to and how it changed.
struct KnowledgePageView: View {
    @Environment(AppStore.self) private var store
    let id: String
    @State var page = DebugLoader<Knowledge.Node>()
    @State var connections = DebugPager<KnowledgeConnection>()
    @State var history = DebugLoader<[Knowledge.Revision]>()
    @State var raw = false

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
        if page.markdown.filled != nil { ReadableOrRaw(raw: $raw) }
        if raw, let markdown = page.markdown.filled {
            CodeBlock(markdown)
        } else if let text = KnowledgeText.withoutClaimTags(page.markdown).filled ?? page.plainText.filled {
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
    @State var state: String? = "open"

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
                        CardTitle(observation.summary, chevron: true) { StateText.pill(observation.state) }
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
            CardTitle(observation.summary) { StateText.pill(observation.state) }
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
                        label: StateText.label(task.state ?? ""),
                        value: task.title ?? task.id,
                        route: task.title == nil ? nil : .brainTask(task.id)
                    )
                }
            }
        }
    }

    private func level(_ level: Double, of top: Int) -> String {
        DebugText.ofLimit(DebugFormat.decimal(level), DebugFormat.number(top))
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
