// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto.debug

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

// The gateway's two databases: running a query, and browsing what each holds.

/** The database a query or a table belongs to. */
enum class DebugStore(val key: String, internal val catalogPath: String, internal val sqlPath: List<String>) {
    Sqlite("sqlite", "sqlite", listOf("sql")),
    Analytics("analytics", "analytics", listOf("analytics", "sql")),
    ;

    companion object {
        fun of(key: String?): DebugStore = entries.firstOrNull { it.key == key } ?: Sqlite
    }
}

@Serializable
data class SqlRequest(val sql: String, val limit: Int? = null)

@Serializable
data class SqlResult(
    val columns: List<String> = emptyList(),
    val columnTypes: List<String> = emptyList(),
    val rows: List<List<JsonElement>> = emptyList(),
    val rowCount: Int = 0,
    val timing: Double = 0.0,
    val truncated: Boolean = false,
    val rowCap: Int? = null,
)

@Serializable
data class CatalogColumn(
    val name: String,
    val type: String = "",
    val nullable: Boolean? = null,
    val description: String? = null,
    val references: String? = null,
)

@Serializable
data class CatalogTable(
    val tableName: String,
    val displayName: String? = null,
    val description: String? = null,
    val sourceId: String? = null,
    val recordCount: Long? = null,
    val columns: List<CatalogColumn> = emptyList(),
    val primaryKey: List<String> = emptyList(),
    val exampleQueries: List<String> = emptyList(),
    val earliestDate: String? = null,
    val latestDate: String? = null,
)

@Serializable
data class CatalogResponse(val tables: List<CatalogTable> = emptyList())

@Serializable
data class CatalogTableDetail(
    val catalog: CatalogTable,
    val sampleColumns: List<String> = emptyList(),
    val sampleRows: List<List<JsonElement>> = emptyList(),
)

@Serializable
data class TableActivityPoint(val day: String, val count: Long = 0)

@Serializable
data class TableActivity(val days: Int = 0, val points: List<TableActivityPoint> = emptyList())
