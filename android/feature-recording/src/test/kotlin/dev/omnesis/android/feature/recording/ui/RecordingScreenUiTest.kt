// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.feature.recording.RecordingAvailability
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The recordings this phone made. All titles are invented. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class RecordingScreenUiTest {
    @get:Rule val compose = createComposeRule()

    @Test fun aRecordingIsDeletedOnlyAfterItIsConfirmed() {
        val deleted = mutableListOf<String>()
        val state = RecordingUiState(
            availability = RecordingAvailability.Availability.AVAILABLE,
            recent = listOf(RecentRecording("r1", "Kitchen plans", "Mon 2 Mar, 09:00", RecentRecording.Status.Sent)),
        )
        compose.setContent {
            MaterialTheme {
                RecordingContent(
                    state = state, onTitleChange = {}, onStart = {}, onPause = {}, onResume = {}, onStop = {}, onWifiOnlyChange = {},
                    onDelete = { deleted += it }, onDismissError = {}, onOpenRecording = {}, onRetryGatewayRecent = {},
                )
            }
        }
        askToDelete()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(emptyList<String>(), deleted)
        askToDelete()
        compose.onNodeWithText("Delete").performClick()
        assertEquals(listOf("r1"), deleted)
    }

    private fun askToDelete() {
        compose.onNodeWithContentDescription("More actions: Kitchen plans").performScrollTo().performClick()
        compose.onNodeWithText("Delete recording").performClick()
        compose.onNodeWithText("Delete this recording?").assertExists()
    }
}
