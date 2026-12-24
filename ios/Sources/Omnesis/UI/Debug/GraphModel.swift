// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the reader chose to see of a graph.
struct GraphOptions: Equatable {
    static let depths = [1, 2, 3, 5, 10, 15]
    static let fanouts = [10, 25, 50, 100, 250, 500]

    var depth = 10
    var fanout = 50
    var collapseDuplicates = true
    var showMentions = true
    var hideAttachmentPeople = false
}

/// One connection of the centred item: what is at the other end, and whether the edge points to it.
struct GraphNeighbour: Equatable, Identifiable {
    let vertex: ConnectionGraph.Vertex
    let outgoing: Bool
    let directed: Bool

    var id: String {
        "\(vertex.id):\(outgoing)"
    }
}

/// The graph as the reader's options leave it.
struct ShownGraph: Equatable {
    var seeds: [String]
    var vertices: [String: ConnectionGraph.Vertex]
    var edges: [ConnectionGraph.Edge]
    /// The duplicates each kept document stands for.
    var merged: [String: [ConnectionGraph.Vertex]] = [:]

    /// What `id` is connected to, by the type of the connection.
    func neighbours(of id: String) -> [(type: String, items: [GraphNeighbour])] {
        var byType: [String: [GraphNeighbour]] = [:]
        for edge in edges where edge.from == id || edge.to == id {
            guard let other = vertices[edge.from == id ? edge.to : edge.from] else { continue }
            byType[edge.type, default: []].append(GraphNeighbour(
                vertex: other,
                outgoing: edge.from == id,
                directed: edge.directed
            ))
        }
        return byType.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
    }
}

extension ConnectionGraph.Vertex {
    var isPerson: Bool {
        kind == "person"
    }

    var isDocument: Bool {
        kind == "document"
    }

    fileprivate var isAttachment: Bool {
        isDocument && documentType == "attachment"
    }
}

extension ConnectionGraph {
    /// Edges that say two documents are the same one.
    private static let duplicateTypes: Set = ["duplicate-content", "near-duplicate"]

    func shown(_ options: GraphOptions) -> ShownGraph {
        let byId = Dictionary(vertices.map { ($0.id, $0) }) { first, _ in first }
        /// An attachment inherits its people from the document that carries it, so those edges repeat
        /// what the parent already says.
        func repeatsParent(_ edge: Edge) -> Bool {
            guard let from = byId[edge.from], let to = byId[edge.to] else { return false }
            return (from.isAttachment && to.isPerson) || (to.isAttachment && from.isPerson)
        }
        let kept = edges.filter { edge in
            (options.showMentions || edge.type != "mentioned") && !(options.hideAttachmentPeople && repeatsParent(edge))
        }
        var shown = byId
        if kept.count != edges.count {
            // A person only the hidden edges led to has no place left in the graph.
            let connected = Set(kept.flatMap { [$0.from, $0.to] })
            shown = byId.filter { !$0.value.isPerson || connected.contains($0.key) }
        }
        let graph = ShownGraph(seeds: seeds, vertices: shown, edges: kept)
        return options.collapseDuplicates ? Self.withoutDuplicates(graph) : graph
    }

    /// Folds each cluster of duplicate documents into one, which takes over all their connections.
    private static func withoutDuplicates(_ graph: ShownGraph) -> ShownGraph {
        let keptFor = keptDuplicates(graph)
        func kept(_ id: String) -> String {
            keptFor[id] ?? id
        }
        var seenEdges = Set<Edge>()
        var seenSeeds = Set<String>()
        let edges = graph.edges.compactMap { edge -> Edge? in
            let moved = Edge(from: kept(edge.from), to: kept(edge.to), type: edge.type, directed: edge.directed)
            guard moved.from != moved.to else { return nil }
            var key = moved
            // An undirected edge is the same one whichever end is named first.
            if !key.directed, key.to < key.from { (key.from, key.to) = (key.to, key.from) }
            return seenEdges.insert(key).inserted ? moved : nil
        }
        let folded = graph.vertices.values.filter { kept($0.id) != $0.id }.sorted { ($0.depth, $0.id) < ($1.depth, $1.id) }
        return ShownGraph(
            seeds: graph.seeds.map(kept).filter { seenSeeds.insert($0).inserted },
            vertices: graph.vertices.filter { kept($0.key) == $0.key },
            edges: edges,
            merged: Dictionary(grouping: folded) { kept($0.id) }
        )
    }

    /// For every document in a cluster of duplicates, the one kept to stand for them: a seed, else the
    /// closest to one.
    private static func keptDuplicates(_ graph: ShownGraph) -> [String: String] {
        var parent: [String: String] = [:]
        func root(_ id: String) -> String {
            var current = id
            while let next = parent[current] {
                current = next
            }
            return current
        }
        for edge in graph.edges where duplicateTypes.contains(edge.type) {
            guard graph.vertices[edge.from]?.isDocument == true, graph.vertices[edge.to]?.isDocument == true else { continue }
            let from = root(edge.from)
            let to = root(edge.to)
            if from != to { parent[from] = to }
        }
        var keptFor: [String: String] = [:]
        let clusters = Dictionary(grouping: graph.vertices.values.filter(\.isDocument)) { root($0.id) }
        for members in clusters.values where members.count > 1 {
            let kept = graph.seeds.first { seed in members.contains { $0.id == seed } }
                ?? members.min { ($0.depth, $0.id) < ($1.depth, $1.id) }?.id
            for member in members {
                keptFor[member.id] = kept
            }
        }
        return keptFor
    }
}

/// How the reader named a starting point.
enum GraphQuery: Equatable {
    case document(String)
    case address(String)
    case words(String)

    init?(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        let lowered = text.lowercased()
        if UUID(uuidString: text) != nil {
            self = .document(text)
        } else if lowered.hasPrefix("https://") || lowered.hasPrefix("http://") {
            self = .address(text)
        } else {
            self = .words(text)
        }
    }
}
