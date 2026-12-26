// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.screenshots.DrawnPicture
import dev.omnesis.android.transport.dto.DocumentAttachment
import dev.omnesis.android.transport.dto.DocumentPreview
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** How the picture views behave as pictures arrive, fail and are tapped. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class DocumentPicturesTest {
    @get:Rule val compose = createComposeRule()

    private val gone = DocumentPreview("/documents/gone/preview")

    private class Pictures : DocumentPictures {
        val asked = CopyOnWriteArrayList<Set<String>>()
        @Volatile var failing = false

        override suspend fun imageData(preview: DocumentPreview): ByteArray =
            DrawnPicture.entries.firstOrNull { it.url == preview.url }?.png() ?: throw IOException("gone")

        override suspend fun forDocuments(ids: Collection<String>): Map<String, DocumentPreview> {
            asked += ids.toSet()
            if (failing) throw IOException("offline")
            return ids.filter { it.startsWith("p") }.associateWith { DrawnPicture.HARBOUR.preview }
        }
    }

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().size

    @Test
    fun a_picture_that_cannot_be_loaded_leaves_no_tile() {
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides Pictures()) {
                OmnesisTheme(darkTheme = false) {
                    Column {
                        DocumentPictureThumbnail(DrawnPicture.HARBOUR.preview)
                        DocumentPictureThumbnail(gone)
                        DocumentPictureThumbnail(null)
                        DocumentPictureBanner(gone, "Gone")
                    }
                }
            }
        }
        compose.waitUntil(10_000) { shown("document.picture") == 1 && shown("document.picture.banner") == 0 }
    }

    @Test
    fun without_a_gateway_nothing_is_shown() {
        compose.setContent { OmnesisTheme(darkTheme = false) { DocumentPictureThumbnail(DrawnPicture.HARBOUR.preview) } }
        assertEquals(0, shown("document.picture"))
    }

    @Test
    fun a_growing_list_asks_only_about_what_is_new_and_a_failure_is_asked_again() {
        val pictures = Pictures()
        var ids by mutableStateOf(setOf("p1", "x"))
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides pictures) {
                val found = rememberDocumentPictures(ids)
                Text("found ${found.keys.sorted()}")
            }
        }
        compose.waitUntil(10_000) { pictures.asked.size == 1 }
        compose.onNodeWithText("found [p1]").assertIsDisplayed()

        pictures.failing = true
        compose.runOnIdle { ids = ids + "p2" }
        compose.waitForIdle()
        compose.waitUntil(10_000) { pictures.asked.size == 2 }
        pictures.failing = false
        compose.runOnIdle { ids = ids + "p3" }
        compose.waitForIdle()
        compose.waitUntil(10_000) { pictures.asked.size == 3 }
        compose.onNodeWithText("found [p1, p2, p3]").assertIsDisplayed()
        assertEquals(listOf(setOf("p1", "x"), setOf("p2"), setOf("p2", "p3")), pictures.asked)
    }

    @Test
    fun the_banner_opens_the_whole_picture_and_close_returns() {
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides Pictures()) {
                OmnesisTheme(darkTheme = false) { DocumentPictureBanner(DrawnPicture.HARBOUR.preview, "Harbour") }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("document.picture.banner").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) {
            runCatching { compose.onNodeWithContentDescription("Picture of Harbour").assertExists() }.isSuccess
        }
        compose.onNodeWithTag("document.picture.banner").performClick()
        compose.waitUntil(10_000) { shown("document.picture.full") == 1 }
        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitUntil(10_000) { shown("document.picture.full") == 0 }
    }

    @Test
    fun every_attachment_has_a_tile_that_opens_its_own_document() {
        var opened: String? = null
        val attachments = listOf(
            DocumentAttachment(id = "a1", externalId = "a1", title = "board.jpg", attachmentId = "a1", preview = DrawnPicture.WHITEBOARD.preview),
            DocumentAttachment(id = "a2", externalId = "a2", title = "agenda.docx", attachmentId = "a2"),
        )
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides Pictures()) {
                OmnesisTheme(darkTheme = false) { AttachmentPictures(attachments, onOpenDocument = { opened = it }) }
            }
        }
        assertEquals(2, shown("document.attachmentPicture"))
        // Each tile reads as one button, so its picture is only in the unmerged tree.
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("document.picture", useUnmergedTree = true).fetchSemanticsNodes().size == 1 }
        compose.onNodeWithText("board.jpg").performClick()
        assertEquals("a1", opened)
        compose.onNodeWithText("agenda.docx").performClick()
        assertEquals("a2", opened)
    }
}
