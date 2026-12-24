// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.transport.dto.debug.DocumentGraph
import dev.omnesis.android.transport.dto.debug.GraphEdge
import dev.omnesis.android.transport.dto.debug.GraphVertex

/** What the reader chose to see of a graph. */
data class GraphOptions(
    val depth: Int = 10,
    val fanout: Int = 50,
    val collapseDuplicates: Boolean = true,
    val showMentions: Boolean = true,
    val hideAttachmentPeople: Boolean = false,
) {
    companion object {
        val DEPTHS = listOf(1, 2, 3, 5, 10, 15)
        val FANOUTS = listOf(10, 25, 50, 100, 250, 500)
    }
}

/** The graph as the reader's options leave it. [merged] holds the duplicates each kept document stands for. */
data class ShownGraph(
    val seeds: List<String>,
    val vertices: Map<String, GraphVertex>,
    val edges: List<GraphEdge>,
    val merged: Map<String, List<GraphVertex>> = emptyMap(),
)

/** One connection of the centred item: what is at the other end, and whether the edge points to it. */
data class GraphNeighbour(val vertex: GraphVertex, val outgoing: Boolean, val directed: Boolean)

private const val DOCUMENT = "document"
private const val PERSON = "person"
private const val MENTIONED = "mentioned"
private const val ATTACHMENT = "attachment"

/** Edges that say two documents are the same one. */
private val duplicateTypes = setOf("duplicate-content", "near-duplicate")

internal fun DocumentGraph.shown(options: GraphOptions): ShownGraph {
    val byId = vertices.associateBy { it.id }
    fun isPerson(id: String) = byId[id]?.kind == PERSON
    fun isAttachment(id: String) = byId[id]?.let { it.kind == DOCUMENT && it.documentType == ATTACHMENT } == true
    // An attachment inherits its people from the document that carries it, so those edges repeat what
    // the parent already says.
    fun repeatsParent(edge: GraphEdge) =
        (isAttachment(edge.from) && isPerson(edge.to)) || (isAttachment(edge.to) && isPerson(edge.from))

    val keptEdges = edges.filter { edge ->
        (options.showMentions || edge.type != MENTIONED) && !(options.hideAttachmentPeople && repeatsParent(edge))
    }
    val filtered = keptEdges.size != edges.size
    val connected = keptEdges.flatMapTo(HashSet()) { listOf(it.from, it.to) }
    // A person only the hidden edges led to has no place left in the graph.
    val keptVertices = vertices.filter { !filtered || it.kind != PERSON || it.id in connected }
    val graph = ShownGraph(seeds, keptVertices.associateBy { it.id }, keptEdges)
    return if (options.collapseDuplicates) graph.withoutDuplicates() else graph
}

/** Folds each cluster of duplicate documents into one, which takes over all their connections. */
private fun ShownGraph.withoutDuplicates(): ShownGraph {
    val parent = HashMap<String, String>()
    fun root(id: String): String {
        var current = id
        while (true) {
            val next = parent[current] ?: return current
            current = next
        }
    }
    for (edge in edges) {
        if (edge.type !in duplicateTypes) continue
        if (vertices[edge.from]?.kind != DOCUMENT || vertices[edge.to]?.kind != DOCUMENT) continue
        val from = root(edge.from)
        val to = root(edge.to)
        if (from != to) parent[from] = to
    }
    val clusters = vertices.values.filter { it.kind == DOCUMENT }.groupBy { root(it.id) }.values.filter { it.size > 1 }
    val keptFor = HashMap<String, String>()
    val merged = HashMap<String, List<GraphVertex>>()
    for (members in clusters) {
        val kept = members.firstOrNull { it.id in seeds } ?: members.minWith(compareBy({ it.depth }, { it.id }))
        members.forEach { keptFor[it.id] = kept.id }
        merged[kept.id] = members - kept
    }
    fun kept(id: String) = keptFor[id] ?: id
    return ShownGraph(
        seeds = seeds.map(::kept).distinct(),
        vertices = vertices.filterKeys { kept(it) == it },
        edges = edges
            .map { it.copy(from = kept(it.from), to = kept(it.to)) }
            .filter { it.from != it.to }
            .distinctBy { if (it.directed) Triple(it.from, it.to, it.type) else Triple(minOf(it.from, it.to), maxOf(it.from, it.to), it.type) },
        merged = merged,
    )
}

/** What [id] is connected to, by the type of the connection. */
internal fun ShownGraph.neighbours(id: String): Map<String, List<GraphNeighbour>> =
    edges.mapNotNull { edge ->
        val other = when (id) {
            edge.from -> edge.to
            edge.to -> edge.from
            else -> return@mapNotNull null
        }
        vertices[other]?.let { edge.type to GraphNeighbour(it, outgoing = edge.from == id, directed = edge.directed) }
    }.groupBy({ it.first }, { it.second }).toSortedMap()

private val documentId = Regex("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")

/** How the reader named a starting point. */
sealed interface GraphQuery {
    data class Document(val id: String) : GraphQuery
    data class Address(val url: String) : GraphQuery
    data class Words(val text: String) : GraphQuery
}

internal fun graphQuery(raw: String): GraphQuery? {
    val text = raw.trim()
    return when {
        text.isEmpty() -> null
        documentId.matches(text) -> GraphQuery.Document(text)
        text.startsWith("https://", ignoreCase = true) || text.startsWith("http://", ignoreCase = true) -> GraphQuery.Address(text)
        else -> GraphQuery.Words(text)
    }
}
