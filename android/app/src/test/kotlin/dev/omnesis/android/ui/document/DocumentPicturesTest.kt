// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.screenshots.DrawnPicture
import dev.omnesis.android.ui.document.DocumentDetailViewModel.DocumentBundle
import dev.omnesis.android.transport.dto.DocumentAttachment
import dev.omnesis.android.transport.dto.DocumentCaption
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.dto.DocumentSummary
import dev.omnesis.android.ui.common.Loadable
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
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
    // Pictures are decoded on another thread. The rule's own dispatcher would apply the result there.
    @OptIn(ExperimentalTestApi::class)
    @get:Rule val compose = createComposeRule(StandardTestDispatcher())

    private val gone = DocumentPreview("/documents/gone/preview")

    private class Pictures(private val gate: CompletableDeferred<Unit> = CompletableDeferred(Unit)) : DocumentPictures {
        val asked = CopyOnWriteArrayList<Set<String>>()
        @Volatile var failing = false

        override suspend fun imageData(preview: DocumentPreview): ByteArray {
            gate.await()
            return DrawnPicture.entries.firstOrNull { it.url == preview.url }?.png() ?: throw IOException("gone")
        }

        override suspend fun forDocuments(ids: Collection<String>, withDescriptions: Boolean): Map<String, DocumentSummary> {
            asked += ids.toSet()
            if (failing) throw IOException("offline")
            return ids.filter { it.startsWith("p") }.associateWith { DocumentSummary(it, DrawnPicture.HARBOUR.preview) }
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
    fun where_no_document_shows_a_picture_a_row_has_its_icon_alone() {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                PicturesFor(setOf("p1")) {
                    Column {
                        Row(Modifier.testTag("icon")) {
                            DocumentRowPicture(DrawnPicture.HARBOUR.preview, ListRowPicture) { Box(Modifier.size(14.dp)) }
                        }
                        Row(Modifier.testTag("nothing")) { DocumentRowPicture(rowPicture("p1"), ListRowPicture) }
                    }
                }
            }
        }
        compose.onNodeWithTag("icon").assertWidthIsEqualTo(14.dp).assertHeightIsEqualTo(14.dp)
        compose.onNodeWithTag("nothing").assertWidthIsEqualTo(0.dp)
        assertEquals(0, shown("document.rowPicture"))
    }

    /** A gateway serves a document's own picture to every client; only one with Image Understanding on has it shown. */
    @Test
    fun the_page_of_a_document_with_a_picture_shows_it_only_where_pictures_are_on() {
        val document = DocumentDetail(
            id = "board", providerId = "files", sourceId = "files:local", externalId = "7", title = "board.jpg", content = "Design. Build.", sourceCreatedAt = "2026-03-04T07:00:00Z",
            preview = DrawnPicture.WHITEBOARD.preview, caption = DocumentCaption("Three boxes joined by arrows.", "studio/vision-2", "2026-03-04T08:00:00Z"),
        )
        var pictures by mutableStateOf<DocumentPictures?>(null)
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides pictures) {
                OmnesisTheme(darkTheme = false) {
                    DocumentDetailContent(
                        Loadable.Content(DocumentBundle(doc = document, people = emptyList(), attachments = emptyList())), onBack = {}, onRetry = {},
                    )
                }
            }
        }
        assertTrue(compose.onAllNodesWithText("board.jpg").fetchSemanticsNodes().isNotEmpty())
        assertEquals(0, shown("document.picture.banner"))
        assertEquals(0, shown("document.imageDescription"))
        compose.runOnIdle { pictures = Pictures() }
        compose.waitUntil(10_000) { shown("document.picture.banner") == 1 && shown("document.imageDescription") == 1 }
        compose.runOnIdle { pictures = null }
        compose.waitUntil(10_000) { shown("document.picture.banner") == 0 && shown("document.imageDescription") == 0 }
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
    fun a_row_keeps_its_icon_until_the_picture_is_there_and_its_square_throughout() {
        val gate = CompletableDeferred<Unit>()
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides Pictures(gate)) {
                OmnesisTheme(darkTheme = false) {
                    Column {
                        for ((id, picture) in listOf("with" to DrawnPicture.HARBOUR.preview, "gone" to gone, "without" to null)) {
                            Row(Modifier.testTag("row.$id").padding(8.dp)) {
                                DocumentRowPicture(picture, CompactRowPicture, Modifier.testTag("slot.$id")) { Box(Modifier.size(14.dp).testTag("icon.$id")) }
                                Text(id, Modifier.height(18.dp))
                            }
                        }
                    }
                }
            }
        }
        fun height(id: String) = compose.onNodeWithTag("row.$id").fetchSemanticsNode().size.height
        listOf("with", "gone", "without").forEach { assertEquals(it, 1, shown("icon.$it")) }
        val before = height("with")
        assertEquals(height("without"), before)
        gate.complete(Unit)
        compose.waitUntil(10_000) { shown("document.rowPicture") == 1 }
        compose.waitForIdle()
        assertEquals(0, shown("icon.with"))
        assertEquals(1, shown("icon.gone"))
        assertEquals(before, height("with"))
        listOf("with", "gone", "without").forEach {
            compose.onNodeWithTag("slot.$it").assertWidthIsEqualTo(24.dp).assertHeightIsEqualTo(24.dp)
        }
    }

    @Test
    fun a_list_asks_once_for_all_its_rows() {
        val pictures = Pictures()
        compose.setContent {
            CompositionLocalProvider(LocalDocumentPictures provides pictures) {
                OmnesisTheme(darkTheme = false) {
                    PicturesFor(setOf("p1", "p2", "x")) {
                        Column {
                            listOf("p1", "p2", "x", null).forEach { DocumentRowPicture(rowPicture(it), CompactRowPicture) { Text("icon $it") } }
                        }
                    }
                }
            }
        }
        compose.waitUntil(10_000) { shown("document.rowPicture") == 2 }
        compose.onNodeWithText("icon x").assertIsDisplayed()
        compose.onNodeWithText("icon null").assertIsDisplayed()
        assertEquals(listOf(setOf("p1", "p2", "x")), pictures.asked)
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

    @Test
    fun files_beyond_the_tiles_are_counted_and_lead_on() {
        var others = 0
        val attachments = listOf(DocumentAttachment(id = "a1", externalId = "a1", title = "agenda.docx", attachmentId = "a1"))
        compose.setContent {
            OmnesisTheme(darkTheme = false) { AttachmentPictures(attachments, onOpenDocument = {}, others = 4, onOpenOthers = { others++ }) }
        }
        compose.onNodeWithContentDescription("4 more attached files").performClick()
        assertEquals(1, others)
    }
}
