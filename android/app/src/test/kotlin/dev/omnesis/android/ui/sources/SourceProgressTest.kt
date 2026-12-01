// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.transport.dto.SourceSyncStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SourceProgressTest {
    @Test
    fun `the bar fills from the server's percentage, or from processed against total`() {
        assertEquals(40.0, progressPercent(SourceSyncStatus.Progress(percentComplete = 40.0))!!, 0.0)
        assertEquals(25.0, progressPercent(SourceSyncStatus.Progress(processed = 1, total = 4))!!, 0.0)
    }

    @Test
    fun `a running count without a total leaves the bar indeterminate`() {
        assertNull(progressPercent(SourceSyncStatus.Progress(processed = 1_204)))
        assertNull(progressPercent(SourceSyncStatus.Progress(processed = 0, total = 0)))
    }

    @Test
    fun `a row shows progress once the run has said anything about it`() {
        val idle = row()
        assertFalse(idle.hasProgress())
        assertTrue(idle.copy(progressDone = 3).hasProgress())
        assertTrue(idle.copy(progressMessage = "Reading app usage").hasProgress())
        assertTrue(idle.copy(progressPercent = 10.0).hasProgress())
    }

    private fun row() = SourceRowUi(
        sourceId = "example:local", label = "Example", accountId = "local",
        icon = SourceIconModel(fallbackInitial = "E"), countLabel = null,
        syncState = "syncing", percentIndexed = null, hostDevice = null,
        lastActivity = null, progressPercent = null, progressMessage = null,
    )
}
