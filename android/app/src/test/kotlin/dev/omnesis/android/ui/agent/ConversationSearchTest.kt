// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import dev.omnesis.android.transport.dto.ConversationMatch
import dev.omnesis.android.transport.dto.ConversationSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ConversationSearchTest {
    private fun conversation(id: String, title: String, snippet: String? = null) =
        ConversationSummary(sessionId = id, title = title, match = snippet?.let { ConversationMatch(it) })

    private fun ids(found: List<ConversationSummary>) = found.map { it.sessionId }

    @Test
    fun a_searching_gateways_answer_is_kept_in_its_own_order() {
        val answered = listOf(conversation("b", "Soup", "plant the tomatoes"), conversation("a", "Garden plan"))
        assertEquals(listOf("b", "a"), ids(conversationMatches("tomatoes", answered, listOf(conversation("c", "Tomatoes")))))
    }

    @Test
    fun a_gateway_that_ignores_the_query_is_searched_by_title() {
        val listed = listOf(conversation("a", "Café budget, spring"), conversation("b", "Marathon plan"))
        val loaded = listed + conversation("c", "Budget for the cafe")
        assertEquals(listOf("a", "c"), ids(conversationMatches(" CAFE \"budget\" ", listed, loaded)))
        assertTrue(conversationMatches("unrelated", listed, loaded).isEmpty())
        assertTrue(conversationMatches("\"", listed, loaded).isEmpty())
    }
}
