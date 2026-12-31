// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.DocumentEventTrail
import dev.omnesis.android.ui.document.DocumentDetailViewModel.DocumentBundle
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DocumentTimelineRetryUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun a_timeline_that_cannot_load_offers_another_try() {
        var reads = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                InspectorContent(
                    bundle = DocumentBundle(
                        doc = DocumentDetail(
                            id = "document-example",
                            providerId = "fictional:example",
                            sourceId = "fictional:example",
                            externalId = "external-example",
                            title = "Marathon entry form",
                            sourceCreatedAt = "2026-01-01T00:00:00Z",
                        ),
                    ),
                    onDone = {},
                    initialTab = InspectorTab.Timeline,
                    loadTrail = {
                        reads += 1
                        if (reads == 1) error("fictional timeline failure") else DocumentEventTrail()
                    },
                )
            }
        }
        compose.onNodeWithTag("document-timeline-failed").assertExists()
        compose.onNodeWithText("Try again").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("document-timeline-failed").assertDoesNotExist()
        assertEquals(2, reads)
    }
}
