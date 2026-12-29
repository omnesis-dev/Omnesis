// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.Loadable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the Sources screen says of the index while the gateway is at work on pictures. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp")
class SourcesHeaderTest {
    @get:Rule val compose = createComposeRule()

    private val reading = ImageSearchStatus("indexing", images = 300, embedded = 100, failed = 1)
    private val describing = ImageCaptionsStatus("describing", described = 40, images = 900, nothing = 5, failed = 5, waiting = 50)

    private fun work(search: ImageSearchStatus? = null, captions: ImageCaptionsStatus? = null) =
        PictureWork.of(StatusSnapshot(imageSearch = search, imageCaptions = captions))

    @Test fun reading_comes_before_describing_and_each_counts_its_own() {
        assertEquals(PictureWork(PictureWork.Kind.READING, 33), work(reading, describing))
        assertEquals(PictureWork(PictureWork.Kind.DESCRIBING, 50), work(reading.copy(state = "ready"), describing))
        assertEquals(PictureWork(PictureWork.Kind.READING, 0), work(ImageSearchStatus("indexing")))
        // An older gateway counts neither the failed ones nor those that wait.
        assertEquals(PictureWork(PictureWork.Kind.DESCRIBING, 5), work(captions = describing.copy(failed = 0, waiting = 0)))
    }

    @Test fun nothing_is_under_way_once_both_are_done_off_or_unable_to_run_and_on_an_older_gateway() {
        for (state in listOf("ready", "off", "unavailable", "resting")) {
            assertNull(state, work(reading.copy(state = state), describing.copy(state = state)))
        }
        assertNull(work())
        assertNull(PictureWork.of(null))
    }

    @Test fun the_header_says_all_is_up_to_date_only_once_the_pictures_are_too() {
        val done = SourcesOverview(
            sourceCount = 1, totalDocs = 200, diskSize = null, indexLabel = "Up to date", totalIndexed = 199, totalIndexErrors = 1,
        )
        var overview by mutableStateOf(done.copy(pictures = work(reading)))
        val row = SourceRowUi("example:local", "Example", null, SourceIconModel(fallbackInitial = "E"), syncState = "idle")
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SourcesContent(
                    Loadable.Content(SourcesContent(overview, listOf(row))), ConnectionState.Connected("d", "GW", listOf("read")),
                    onOpenMenu = {}, onRetry = {}, onOpenSource = {},
                )
            }
        }
        fun says(words: String, next: SourcesOverview) {
            compose.runOnIdle { overview = next }
            compose.waitForIdle()
            compose.onNodeWithText(words).assertExists()
        }
        says("Reading pictures 33%", overview)
        compose.onNodeWithText("Up to date").assertDoesNotExist()
        says("Describing pictures 50%", done.copy(pictures = work(captions = describing)))
        says("Up to date", done)
        // The text index comes first.
        says("Indexing 50%", done.copy(totalIndexed = 99, pictures = work(reading)))
        says("Indexer off", done.copy(enabled = false, pictures = work(reading)))
    }
}
