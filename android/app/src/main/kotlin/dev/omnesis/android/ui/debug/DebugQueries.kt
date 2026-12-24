// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.transport.dto.debug.DebugJson
import dev.omnesis.android.transport.dto.debug.DebugStore
import dev.omnesis.android.transport.dto.debug.SqlResult
import javax.inject.Inject
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

@Serializable
data class SavedQuery(val name: String, val sql: String)

/** What the owner ran and kept against one database. */
@Serializable
data class QueryBook(val recent: List<String> = emptyList(), val saved: List<SavedQuery> = emptyList()) {
    /** Puts [sql] first, once, and forgets the oldest past the limit. */
    fun ran(sql: String): QueryBook {
        val text = sql.trim()
        return if (text.isEmpty()) this else copy(recent = (listOf(text) + (recent - text)).take(MAX_RECENT))
    }

    /** Keeps [sql] under [name], replacing a query already kept under it. */
    fun save(name: String, sql: String): QueryBook {
        val entry = SavedQuery(name.trim(), sql.trim())
        if (entry.name.isEmpty() || entry.sql.isEmpty()) return this
        return copy(saved = (saved.filterNot { it.name == entry.name } + entry).sortedBy { it.name.lowercase() })
    }

    fun forget(name: String): QueryBook = copy(saved = saved.filterNot { it.name == name })

    companion object {
        const val MAX_RECENT = 50
    }
}

/** Keeps a [QueryBook] per database. It stays on this phone: a query can quote the owner's data. */
interface QueryBooks {
    fun read(store: DebugStore): QueryBook
    fun write(store: DebugStore, book: QueryBook)
}

class LocalQueryBooks @Inject constructor(@ApplicationContext context: Context) : QueryBooks {
    private val preferences = context.getSharedPreferences("debug-queries", Context.MODE_PRIVATE)

    override fun read(store: DebugStore): QueryBook = preferences.getString(store.key, null)
        ?.let { runCatching { DebugJson.decodeFromString<QueryBook>(it) }.getOrNull() }
        ?: QueryBook()

    override fun write(store: DebugStore, book: QueryBook) =
        preferences.edit().putString(store.key, DebugJson.encodeToString(QueryBook.serializer(), book)).apply()
}

/** RFC 4180 text, with a header line. A null is an empty field. */
internal fun SqlResult.toCsv(): String = (listOf(columns) + rows.map { row -> row.map { if (it is JsonNull) "" else it.cellText() } })
    .joinToString(separator = "\r\n", postfix = "\r\n") { line -> line.joinToString(",", transform = ::csvField) }

private fun csvField(value: String): String =
    if (value.any { it == ',' || it == '"' || it == '\n' || it == '\r' }) "\"${value.replace("\"", "\"\"")}\"" else value

/** The rows as a JSON array of objects keyed by column. */
internal fun SqlResult.toJson(): String =
    JsonArray(rows.map { row -> JsonObject(columns.zip(row).toMap()) }).pretty()

/** A name as SQL reads it: quoted unless it is a plain lowercase identifier. */
internal fun sqlIdentifier(name: String): String =
    if (Regex("[a-z_][a-z0-9_]*").matches(name)) name else "\"${name.replace("\"", "\"\"")}\""

/** [sql] with [name] added at the end, one space after what is there. */
internal fun insertIdentifier(sql: String, name: String): String {
    val identifier = sqlIdentifier(name)
    return if (sql.isEmpty() || sql.last().isWhitespace()) sql + identifier else "$sql $identifier"
}
