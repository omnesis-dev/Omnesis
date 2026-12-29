// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.transport.dto.ContentPass
import dev.omnesis.android.transport.dto.SourceRecord
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SourceContentPassesTest {
    private fun source(id: String, vararg passes: ContentPass) =
        SourceRecord(id = id, type = id.substringBefore(':'), accountId = "local", contentPasses = passes.toList())

    @Test
    fun progress_is_read_now_and_then_and_a_failed_read_changes_nothing() = runTest {
        val shown = mutableListOf<List<ContentPass>>()
        var reads = 0
        val following = launch {
            followContentPasses("notes:local", listing = {
                when (reads++) {
                    0 -> listOf(source("other:local"), source("notes:local", ContentPass("pdfs", "running", seen = 1)))
                    1 -> throw IOException("offline")
                    2 -> listOf(source("other:local"))
                    else -> listOf(source("notes:local"))
                }
            }) { shown += it }
        }
        runCurrent()
        assertEquals(0, reads)
        repeat(4) { advanceTimeBy(5_001) }
        following.cancel()
        assertEquals(4, reads)
        assertEquals(listOf(listOf(ContentPass("pdfs", "running", seen = 1)), emptyList()), shown)
    }
}
