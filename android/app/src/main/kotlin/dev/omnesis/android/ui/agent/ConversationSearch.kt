// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import dev.omnesis.android.transport.dto.ConversationSummary
import java.text.Normalizer

/** The search over past conversations: what was typed, and what it found. */
data class ConversationSearchState(
    val query: String = "",
    val searching: Boolean = false,
    /** Best match first. */
    val results: List<ConversationSummary> = emptyList(),
    val error: String? = null,
) {
    val isActive: Boolean get() = query.isNotBlank()
}

/** The gateway refuses a longer query. */
internal const val CONVERSATION_QUERY_MAX = 200

/**
 * The conversations to show for [query], given what the gateway [answered] and what is already
 * [loaded].
 *
 * A gateway that searches marks the passages it matched. When nothing is marked, the answer is
 * either matches on titles alone or, from a gateway that ignores the query, the ordinary list; the
 * two look alike, so only titles that hold every word are kept, wherever they were read from.
 */
internal fun conversationMatches(
    query: String,
    answered: List<ConversationSummary>,
    loaded: List<ConversationSummary>,
): List<ConversationSummary> {
    if (answered.any { it.match != null }) return answered
    val words = folded(query).split(WHITESPACE)
        .map { it.replace(EDGE_PUNCTUATION, "") }
        .filter { it.isNotEmpty() }
    if (words.isEmpty()) return emptyList()
    return (answered + loaded).distinctBy { it.sessionId }.filter { conversation ->
        val title = folded(conversation.title)
        words.all { it in title }
    }
}

private val WHITESPACE = Regex("\\s+")
private val EDGE_PUNCTUATION = Regex("^[\"'(]+|[\"'),.!?;:]+$")
private val COMBINING_MARKS = Regex("\\p{M}+")

/** Lower case without diacritics, as the gateway compares titles. */
private fun folded(text: String): String =
    Normalizer.normalize(text, Normalizer.Form.NFD).replace(COMBINING_MARKS, "").lowercase()
