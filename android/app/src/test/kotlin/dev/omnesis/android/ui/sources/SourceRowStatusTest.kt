// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.ui.test.junit4.createComposeRule
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant

/** The one line a source has in the list. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SourceRowStatusTest {
    @get:Rule val compose = createComposeRule()

    private val row = SourceRowUi(
        sourceId = "example:local", label = "Example", account = null,
        icon = SourceIconModel(fallbackInitial = "E"), syncState = "synced",
    )
    private val folder = NoticeUi(NoticeSeverity.WARNING, "One folder could not be read")

    private fun texts(vararg rows: SourceRowUi): List<String> {
        val read = mutableListOf<String>()
        compose.setContent { OmnesisTheme(darkTheme = false) { rows.forEach { read += sourceRowStatus(it).first } } }
        compose.waitForIdle()
        return read.take(rows.size)
    }

    @Test
    fun `a source that works says when it last synced`() {
        val recent = Instant.now().minusSeconds(3 * 3600 + 60).toString()
        assertEquals(
            listOf("Synced 3h ago", "Not synced yet", "Syncing", "Past data only"),
            texts(
                row.copy(lastSyncAt = recent),
                row.copy(syncState = "idle"),
                row.copy(syncState = "syncing", lastSyncAt = recent),
                row.copy(syncState = "historical", lastSyncAt = recent),
            ),
        )
    }

    @Test
    fun `what is wrong comes before how it is doing`() {
        assertEquals(
            listOf("Sync failed", "Sign-in needed", "Sign-in expires soon", "No new data", "One folder could not be read"),
            texts(
                row.copy(syncState = "error", worstNotice = NoticeUi(NoticeSeverity.ERROR, "The last sync failed")),
                row.copy(syncState = "needs-auth"),
                row.copy(syncState = "auth-expiring"),
                row.copy(syncState = "stale"),
                row.copy(worstNotice = folder),
            ),
        )
    }

    @Test
    fun `pairing a device again comes before anything else`() {
        assertEquals(
            listOf("Needs reconnecting · 40% ready to search"),
            texts(row.copy(syncState = "error", needsReconnecting = true, percentIndexed = 40.0)),
        )
    }

    @Test
    fun `a note is left to the source's page, and pausing covers any problem`() {
        assertEquals(
            listOf("Synced", "Paused", "Paused"),
            texts(
                row.copy(worstNotice = NoticeUi(NoticeSeverity.INFO, "Only recent history is reachable")),
                row.copy(paused = true, worstNotice = folder),
                row.copy(paused = true, syncState = "stale"),
            ),
        )
    }

    @Test
    fun `the share that can be searched shows only while it is not all of it`() {
        assertEquals(
            listOf("Synced · 98% ready to search", "Synced"),
            texts(row.copy(percentIndexed = 98.7), row.copy(percentIndexed = 100.0)),
        )
    }

    @Test
    fun `a state this build does not know is shown as sent`() {
        assertEquals(listOf("some-future-state", "Not synced yet"), texts(row.copy(syncState = "some-future-state"), row.copy(syncState = "")))
    }
}
