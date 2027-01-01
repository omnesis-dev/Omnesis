// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToKey
import androidx.compose.ui.test.performScrollToNode
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.SearchNotice
import dev.omnesis.android.transport.dto.SearchResponse
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.transport.dto.SearchTiming
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** How a search asks for more results, and what the page says about them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SearchPagingTest {
    @get:Rule val compose = createComposeRule()

    private fun items(ids: Iterable<Any>) = ids.map {
        SearchResultItem(
            documentId = "$it", sourceId = "notes:local", documentType = "note", title = "Budget $it",
            sourceCreatedAt = "2026-03-04T07:00:00Z", chunkText = "The budget.", score = 0.5,
        )
    }

    private fun results(ids: Iterable<Any>, more: SearchPaging.More = SearchPaging.More.Idle) =
        SearchViewModel.Status.Results(items(ids), 12.0, paging = SearchPaging(1, "budget", more = more))

    @Test
    fun `more results go after those already shown`() {
        // The longer list may rank what is already shown differently.
        val more = results(listOf("a", "b"), SearchPaging.More.Loading).adding(items(listOf("c", "b", "a")), limit = 3)
        assertEquals(listOf("a", "b", "c"), more.items.map { it.documentId })
        assertEquals(SearchPaging(1, "budget"), more.paging)
    }

    @Test
    fun `the list ends when fewer come than were asked for, none are new, or it is as long as it gets`() {
        val shown = results(0 until 30)
        assertFalse(shown.adding(items(0 until 60), limit = 60).paging!!.complete)
        assertTrue(shown.adding(items(0 until 45), limit = 60).paging!!.complete)
        assertTrue(shown.adding(items(0 until 30), limit = 30).paging!!.complete)
        assertTrue(shown.adding(items(0 until 210), limit = 210).paging!!.complete)
    }

    @Test
    fun `more is asked for once at a time, and not while the search runs again`() {
        val shown = results(0 until 30)
        assertEquals(SearchPaging.More.Loading, shown.askingForMore()?.paging?.more)
        assertNull(shown.askingForMore()?.askingForMore())
        assertNull(shown.copy(refreshing = true).askingForMore())
        assertNull(shown.copy(paging = SearchPaging(1, "budget", complete = true)).askingForMore())
        assertNull(shown.copy(paging = null).askingForMore())
        assertEquals(SearchPaging.More.Loading, results(0 until 30, SearchPaging.More.Failed).askingForMore()?.paging?.more)
    }

    @Test
    fun `an answer for an earlier search changes nothing`() {
        val state = SearchViewModel.State(query = "trip", status = results(0 until 30))
        assertSame(state, state.updatingResults(round = 0) { error("not these results") })
        val edited = state.updatingResults(round = 1) { it.copy(tookMs = 5.0) }
        assertEquals(5.0, (edited.status as SearchViewModel.Status.Results).tookMs!!, 0.0)
    }

    @Test
    fun `only a gateway that cannot tell who me is makes the page say so`() {
        fun answer(vararg notices: SearchNotice) = SearchResponse(notices = notices.toList())
        assertTrue(ownerUnknown(answer(SearchNotice("person", "error", "with:me"))))
        assertFalse(ownerUnknown(answer(SearchNotice("person", "info", "from:me"))))
        assertFalse(ownerUnknown(answer(SearchNotice("person", "error", "from:merida"))))
        assertFalse(ownerUnknown(answer(SearchNotice("date", "error", "after:me"))))
        assertFalse(ownerUnknown(SearchResponse()))
    }

    @Test
    fun `reaching the end asks for more, and a failure waits for another try`() {
        var status by mutableStateOf<SearchViewModel.Status>(results(0 until 30))
        var asked = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SearchContent(
                    state = SearchViewModel.State(query = "budget", lastQuery = "budget", hasSearched = true, status = status),
                    connection = ConnectionState.Connected("d1", "Studio Northstar", listOf("read")),
                    onOpenMenu = {}, onQueryChange = {}, onSearch = {}, onOpenDocument = {},
                    onLoadMore = { asked++ },
                )
            }
        }
        compose.onNodeWithTag("search.count").assertTextEquals("First 30 results")
        assertEquals("the end is not on screen", 0, asked)
        compose.onNode(hasScrollToNodeAction()).performScrollToKey("search-more")
        compose.runOnIdle { assertEquals(1, asked) }
        compose.runOnIdle { status = results(0 until 30, SearchPaging.More.Failed) }
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("Try again"))
        compose.onNodeWithText("More results could not be loaded.").assertExists()
        compose.onNodeWithText("Try again").performClick()
        assertEquals(2, asked)
        compose.runOnIdle { status = results(0 until 42).copy(paging = SearchPaging(1, "budget", complete = true)) }
        compose.onNodeWithText("Try again").assertDoesNotExist()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("42 results"))
    }

    @Test
    fun `the diagnostics do not repeat the number of results`() {
        val found = results(0 until 1).copy(
            paging = SearchPaging(1, "budget", complete = true),
            response = SearchResponse(
                results = items(0 until 1),
                timing = SearchTiming(totalMs = 187.0, bm25Candidates = 50, vectorCandidates = 40),
            ),
        )
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SearchContent(
                    state = SearchViewModel.State(query = "budget", lastQuery = "budget", hasSearched = true, status = found),
                    connection = ConnectionState.Connected("d1", "Studio Northstar", listOf("read")),
                    onOpenMenu = {}, onQueryChange = {}, onSearch = {}, onOpenDocument = {},
                )
            }
        }
        compose.onNodeWithTag("search.count").assertTextEquals("1 result")
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("vec 40"))
        compose.onNodeWithText("187ms").assertExists()
        compose.onAllNodesWithText("1 result").fetchSemanticsNodes().let { assertTrue(it.size <= 1) }
    }
}
