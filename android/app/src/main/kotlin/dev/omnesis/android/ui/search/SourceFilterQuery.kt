// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

/**
 * The search screen's source chips, as edits to the query text.
 *
 * A chip is not separate state: it is a `source:<type>` token in the query. Selecting one
 * appends the token, deselecting removes it, and a chip reads as selected whenever the query
 * holds a matching token, so a token typed by hand lights the same chip. Several tokens OR
 * together in the gateway's query parser.
 *
 * Same rules as the portal's `js/lib/search-source-filter.js`; keep the two in step.
 */
internal object SourceFilterQuery {
    data class Token(val range: IntRange, /** As written, quotes stripped. */ val value: String)

    private const val KEY = "source:"

    /**
     * Every `source:` token in [query], in order.
     *
     * A token starts at the beginning of the query or after whitespace, so `resource:web` is not
     * one. Its value is quoted or runs to the next whitespace. Text inside a matched pair of
     * quotes is never a token: `"notes source:web"` searches for that phrase. A quote with no
     * partner is an ordinary character, so an unfinished phrase does not hide the tokens after it.
     */
    fun tokens(query: String): List<Token> {
        val found = mutableListOf<Token>()
        var index = 0
        while (index < query.length) {
            if (query[index] == '"') {
                val close = query.indexOf('"', index + 1)
                if (close >= 0) {
                    index = close + 1
                    continue
                }
            }
            val token = if (index == 0 || query[index - 1].isWhitespace()) tokenAt(index, query) else null
            if (token != null) {
                found += token
                index = token.range.last + 1
            } else {
                index++
            }
        }
        return found
    }

    /**
     * Whether the query holds a token naming exactly this bare type, ignoring case. A token naming
     * one account (`source:<type>:<account>`) is a narrower filter and does not light the chip.
     */
    fun contains(type: String, query: String): Boolean =
        tokens(query).any { it.value.equals(type, ignoreCase = true) }

    fun adding(type: String, query: String): String = "${query.trim()} $KEY$type".trim()

    /**
     * The query without its tokens for this type. The whitespace around each removed token
     * collapses to one space, or to nothing at either end; every other character is kept.
     */
    fun removing(type: String, query: String): String {
        var text = query
        while (true) {
            val token = tokens(text).lastOrNull { it.value.equals(type, ignoreCase = true) } ?: return text
            val before = text.substring(0, token.range.first).trimEnd()
            val after = text.substring(token.range.last + 1).trimStart()
            text = if (before.isNotEmpty() && after.isNotEmpty()) "$before $after" else before + after
        }
    }

    fun toggling(type: String, query: String): String =
        if (contains(type, query)) removing(type, query) else adding(type, query)

    private fun tokenAt(start: Int, query: String): Token? {
        if (!query.startsWith(KEY, startIndex = start, ignoreCase = true)) return null
        val valueStart = start + KEY.length
        if (query.getOrNull(valueStart) == '"') {
            val close = query.indexOf('"', valueStart + 1)
            if (close > valueStart + 1) return Token(start..close, query.substring(valueStart + 1, close))
        }
        val end = (valueStart until query.length).firstOrNull { query[it].isWhitespace() } ?: query.length
        return if (end > valueStart) Token(start until end, query.substring(valueStart, end)) else null
    }
}
