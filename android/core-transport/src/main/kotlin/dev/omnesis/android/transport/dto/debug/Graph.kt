// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto.debug

import kotlinx.serialization.Serializable

// `GET /documents/:id/graph` — the documents and people connected to one starting point.

@Serializable
data class GraphVertex(
    val id: String,
    val kind: String = "",
    val depth: Int = 0,
    val documentId: String? = null,
    val personId: String? = null,
    val canonicalName: String? = null,
    val title: String? = null,
    val sourceId: String? = null,
    val documentType: String? = null,
)

@Serializable
data class GraphEdge(
    val from: String = "",
    val to: String = "",
    val type: String = "",
    val directed: Boolean = false,
)

@Serializable
data class DocumentGraph(
    val seeds: List<String> = emptyList(),
    val vertices: List<GraphVertex> = emptyList(),
    val edges: List<GraphEdge> = emptyList(),
    val truncated: Boolean = false,
)
