// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.debug.BrainPage
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DebugLoadingTest {
    @Test
    fun aFailedRefreshKeepsTheValueAndSaysItIsOld() = runTest {
        var fail = false
        val loader = DebugLoader { if (fail) throw IOException("gone") else "value" }
        loader.load()
        assertFalse(loader.state.value.stale)
        fail = true
        loader.load()
        assertEquals("value", loader.state.value.value)
        assertTrue(loader.state.value.stale)
        assertFalse(loader.state.value.unsupported)
        fail = false
        loader.load()
        assertFalse(loader.state.value.stale)
    }

    @Test
    fun onlyAFirstReadThatFindsNothingMeansUnsupported() = runTest {
        var missing = true
        val loader = DebugLoader { if (missing) throw GatewayException.NotFound() else 1 }
        loader.load()
        assertTrue(loader.state.value.unsupported)
        missing = false
        loader.load()
        missing = true
        loader.load()
        assertFalse(loader.state.value.unsupported)
        assertTrue(loader.state.value.stale)
    }

    @Test
    fun theNewestOfTwoOverlappingReadsAnswers() = runTest {
        val answers = ArrayDeque(listOf(CompletableDeferred<String>(), CompletableDeferred()))
        val (old, new) = answers.toList()
        val loader = DebugLoader { answers.removeFirst().await() }
        launch { loader.load() }
        runCurrent()
        launch { loader.load(clear = true) }
        runCurrent()
        new.complete("new")
        runCurrent()
        old.complete("old")
        runCurrent()
        assertEquals("new", loader.state.value.value)
        assertFalse(loader.state.value.loading)
    }

    @Test
    fun aReadThatIsCancelledIsNotAFailure() = runTest {
        val loader = DebugLoader { CompletableDeferred<String>().await() }
        val job = launch { loader.load() }
        runCurrent()
        job.cancel()
        runCurrent()
        assertFalse(loader.state.value.loading)
        assertNull(loader.state.value.error)
    }

    @Test
    fun pagesAreAddedWithoutRepeatsUntilTheLast() = runTest {
        val pager = DebugPager(this, { it: String -> it }) { cursor ->
            if (cursor == null) BrainPage(listOf("a", "b"), topCursor = "2") else BrainPage(listOf("b", "c"))
        }
        pager.reload()
        runCurrent()
        assertEquals("2", pager.state.value.nextCursor)
        pager.loadMore()
        runCurrent()
        assertEquals(listOf("a", "b", "c"), pager.state.value.items)
        assertNull(pager.state.value.nextCursor)
    }

    @Test
    fun aPageThatFailsCanBeAskedForAgain() = runTest {
        var fail = true
        val pager = DebugPager(this, { it: String -> it }) { cursor ->
            when {
                cursor == null -> BrainPage(listOf("a"), topCursor = "2")
                fail -> throw IOException("gone")
                else -> BrainPage(listOf("b"))
            }
        }
        pager.reload()
        runCurrent()
        pager.loadMore()
        runCurrent()
        assertTrue(pager.state.value.moreError)
        assertEquals(listOf("a"), pager.state.value.items)
        fail = false
        pager.loadMore()
        runCurrent()
        assertEquals(listOf("a", "b"), pager.state.value.items)
    }

    @Test
    fun aPageOfTheOldFilterNeverLandsUnderTheNewOne() = runTest {
        var filter = "old"
        val slow = CompletableDeferred<Unit>()
        val pager = DebugPager(this, { it: String -> it }) {
            val asked = filter
            if (asked == "old") slow.await()
            BrainPage(listOf(asked))
        }
        pager.reload()
        runCurrent()
        filter = "new"
        pager.reload(clear = true)
        slow.complete(Unit)
        runCurrent()
        assertEquals(listOf("new"), pager.state.value.items)
    }

    @Test
    fun oneActionRunsAtATimeAndItsFailureIsKept() = runTest {
        val actions = DebugActions(this)
        val gate = CompletableDeferred<Unit>()
        var runs = 0
        actions.run { runs++; gate.await(); throw IOException("refused") }
        actions.run { runs++ }
        runCurrent()
        assertTrue(actions.state.value.running)
        gate.complete(Unit)
        runCurrent()
        assertEquals(1, runs)
        assertEquals("refused", actions.state.value.error?.message)
    }
}
