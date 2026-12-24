// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A place the graph can start from: a document, or a person through a document that names them.
enum GraphStart: Hashable, Identifiable {
    case document(String, title: String?, sourceId: String?)
    case person(String, name: String)

    var id: String {
        switch self {
        case .document(let id, _, _): "document:\(id)"
        case .person(let id, _): "person:\(id)"
        }
    }

    fileprivate func read(_ options: GraphOptions, _ store: AppStore) async throws -> ConnectionGraph {
        let documentId: String
        switch self {
        case .document(let id, _, _): documentId = id
        case .person(let id, _):
            guard let first = try await store.search?.getPersonDocuments(id: id, limit: 1).first else { return ConnectionGraph() }
            documentId = first.id
        }
        return try await store.debug {
            try await $0.documentGraph(id: documentId, depth: options.depth, fanout: options.fanout)
        }
    }
}

/// Finds a document or a person to follow connections from.
struct DebugGraphView: View {
    @Environment(AppStore.self) private var store
    @State var starts = DebugLoader<[GraphStart]>()
    @State private var text = ""

    var body: some View {
        DebugScreen(title: DebugText.graph) {
            HStack {
                TextField(DebugText.findDocument, text: $text)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .onSubmit(search)
                Button(action: search) { Image(systemName: "magnifyingglass").frame(width: 44, height: 44) }
                    .accessibilityLabel(DebugText.findDocument)
                    .disabled(GraphQuery(text) == nil)
            }
            .padding(.leading, Theme.Spacing.md)
            .background(Theme.bgSecondary, in: .rect(cornerRadius: Theme.Radius.medium))
            if !starts.hasValue, starts.error == nil, !starts.loading {
                // Nothing was looked for yet, so there is nothing to load.
                EmptyNote(DebugText.graphStartHint)
            } else {
                DebugLoaded(load: starts, what: "find a document or a person", retry: find, content: {
                    let found = starts.value ?? []
                    if found.isEmpty { EmptyNote(DebugText.graphUnresolved) }
                    ForEach(found) { start in
                        NavigationLink { DebugConnectionsView(explorer: GraphExplorer(start: start)) } label: { card(start) }
                            .buttonStyle(.plain)
                    }
                })
            }
        }
        .scrollDismissesKeyboard(.immediately)
    }

    private func search() {
        guard GraphQuery(text) != nil else { return }
        Task { await find() }
    }

    private func find() async {
        guard let query = GraphQuery(text) else { return }
        await starts.load(clear: true) {
            guard let search = store.search else { throw CancellationError() }
            switch query {
            case .document(let id):
                return try await [Self.document(id, search)]
            case .address(let url):
                var found: [GraphStart] = []
                for id in try await store.debug({ try await $0.documentIds(url: url) }) {
                    try await found.append(Self.document(id, search))
                }
                return found
            case .words(let words):
                async let people = search.listPeople(query: words, limit: 5)
                async let documents = search.search(text: words, limit: 20).results
                var seen = Set<String>()
                return try await people.map { .person($0.id, name: $0.canonicalName) } + documents
                    .filter { seen.insert($0.documentId).inserted }
                    .map { .document($0.documentId, title: $0.title, sourceId: $0.sourceId) }
            }
        }
    }

    private static func document(_ id: String, _ search: SearchClient) async throws -> GraphStart {
        let document = try await search.getDocument(id: id)
        return .document(id, title: document.title, sourceId: document.sourceId)
    }

    private func card(_ start: GraphStart) -> some View {
        DebugCard {
            switch start {
            case .document(_, let title, let sourceId):
                CardTitle(title?.filled ?? DebugText.untitledDocument, chevron: true) {
                    if let sourceId { SourceIconView(sourceId: sourceId, store: store, size: 18) }
                }
                if let sourceId { Secondary(store.sourceDisplayName(forType: sourceTypeFromId(sourceId))) }
            case .person(_, let name):
                CardTitle(name.filled ?? DebugText.person, chevron: true)
                Secondary(DebugText.person)
            }
        }
    }
}

/// The graph around one start, shared by every screen the reader opens while following it.
@MainActor
@Observable
final class GraphExplorer {
    let start: GraphStart
    var options = GraphOptions()
    let graph: DebugLoader<ConnectionGraph>

    init(start: GraphStart, graph: ConnectionGraph? = nil) {
        self.start = start
        self.graph = DebugLoader(graph)
    }

    /// The item to show for `centre`. One the options now hide gives way to where the reader started.
    func centre(_ centre: String?, in shown: ShownGraph) -> ConnectionGraph.Vertex? {
        if let vertex = centre.flatMap({ shown.vertices[$0] }) { return vertex }
        if case .person(let id, _) = start, let person = shown.vertices.values.first(where: { $0.personId == id }) {
            return person
        }
        return shown.seeds.lazy.compactMap { shown.vertices[$0] }.first
    }
}

/// One item of the graph and everything one step from it, grouped by how they are connected.
struct DebugConnectionsView: View {
    private struct Walk: Equatable {
        let depth: Int
        let fanout: Int
    }

    @Environment(AppStore.self) private var store
    @State var explorer: GraphExplorer
    /// Nil shows the item the reader started from.
    var centre: String?

    var body: some View {
        DebugScreen(title: DebugText.graph, refresh: load) {
            DebugCard { Disclosure(DebugText.graphOptions) { options } }
            DebugLoaded(load: explorer.graph, what: "load the graph", retry: load, content: {
                if let graph = explorer.graph.value { around(graph) }
            })
        }
        .loadOnce(explorer.graph, load)
        // Only these two change what the gateway walks; the rest is a view of the same graph.
        .onChange(of: Walk(depth: explorer.options.depth, fanout: explorer.options.fanout)) { Task { await load() } }
    }

    private func load() async {
        await explorer.graph.load { try await explorer.start.read(explorer.options, store) }
    }

    @ViewBuilder
    private var options: some View {
        Secondary(DebugText.graphDepth)
        Choices(options: GraphOptions.depths.map { ($0, DebugFormat.number($0)) }, selection: $explorer.options.depth)
        Secondary(DebugText.graphFanout)
        Choices(options: GraphOptions.fanouts.map { ($0, DebugFormat.number($0)) }, selection: $explorer.options.fanout)
        Group {
            Toggle(DebugText.graphCollapse, isOn: $explorer.options.collapseDuplicates)
            Toggle(DebugText.graphMentions, isOn: $explorer.options.showMentions)
            Toggle(DebugText.graphHideAttachment, isOn: $explorer.options.hideAttachmentPeople)
        }
        .scaledFont(size: 15)
        .tint(Theme.accent)
    }

    @ViewBuilder
    private func around(_ graph: ConnectionGraph) -> some View {
        let shown = graph.shown(explorer.options)
        if let vertex = explorer.centre(centre, in: shown) {
            centreCard(vertex, merged: shown.merged[vertex.id] ?? [])
            if graph.truncated { Notice(DebugText.graphTruncated, tint: Theme.warning) }
            let groups = shown.neighbours(of: vertex.id)
            if groups.isEmpty { EmptyNote(DebugText.noConnections) }
            ForEach(groups, id: \.type) { type, neighbours in
                TitledList("\(DebugFormat.humanized(type)) · \(DebugFormat.number(neighbours.count))") {
                    ForEach(neighbours) { neighbour($0) }
                }
            }
            Secondary(DebugText.graphStats(DebugFormat.number(shown.vertices.count), DebugFormat.number(shown.edges.count)))
        } else {
            EmptyNote(DebugText.nothing)
        }
    }

    private func neighbour(_ neighbour: GraphNeighbour) -> some View {
        NavigationLink { DebugConnectionsView(explorer: explorer, centre: neighbour.vertex.id) } label: {
            DebugCard {
                CardTitle(title(neighbour.vertex), chevron: true) { icon(neighbour.vertex) }
                let arrow = neighbour.outgoing ? "→" : "←"
                Secondary(neighbour.directed ? "\(arrow) \(kind(neighbour.vertex))" : kind(neighbour.vertex))
            }
        }
        .buttonStyle(.plain)
    }

    private func centreCard(_ vertex: ConnectionGraph.Vertex, merged: [ConnectionGraph.Vertex]) -> some View {
        DebugCard {
            CardTitle(title(vertex)) { icon(vertex) }
            Secondary(kind(vertex))
            if let id = vertex.documentId { LinkRow(title: DebugText.openDocument, route: .document(id, title: vertex.title)) }
            if let id = vertex.personId { LinkRow(title: DebugText.openPerson, route: .person(id, name: vertex.canonicalName)) }
            if !merged.isEmpty {
                Disclosure(DebugText.mergedN(DebugFormat.number(merged.count))) {
                    ForEach(merged) { duplicate in
                        if let id = duplicate.documentId {
                            LinkRow(title: "\(title(duplicate)) · \(kind(duplicate))", route: .document(id, title: duplicate.title))
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func icon(_ vertex: ConnectionGraph.Vertex) -> some View {
        if let sourceId = vertex.sourceId { SourceIconView(sourceId: sourceId, store: store, size: 18) }
    }

    private func title(_ vertex: ConnectionGraph.Vertex) -> String {
        (vertex.canonicalName ?? vertex.title)?.filled ?? (vertex.isPerson ? DebugText.person : DebugText.untitledDocument)
    }

    private func kind(_ vertex: ConnectionGraph.Vertex) -> String {
        if vertex.isPerson { return DebugText.person }
        let type = vertex.documentType.map(DebugFormat.humanized)
        guard let sourceId = vertex.sourceId else { return vertex.isDocument ? type ?? DebugFormat.missing : DebugText.record }
        return [store.sourceDisplayName(forType: sourceTypeFromId(sourceId)), type].compactMap(\.self).joined(separator: " · ")
    }
}
#endif
