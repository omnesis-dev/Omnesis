// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.EnrichShare
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.NoteEntryDto
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareReceipt
import dev.omnesis.android.transport.dto.ShareResult
import dev.omnesis.android.ui.notes.NoteHistoryRow
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ShareReceiptTest {
    @get:Rule val compose = createComposeRule()
    private val link = ShareResult("url", "Example", "ready", url = "https://example.org", documentId = "one",
        title = "How to build a sundial", enrich = LinkDepth.FULL)
    private val file = ShareResult("file", "plan.pdf", "ready", documentId = "two", mimeType = "application/pdf",
        pages = 4, size = 4500, hasOriginal = true)
    private val date = "2026-04-01T11:00:00Z"
    private val note = NoteEntryDto("note", "2026-04-01", date, date, "Shared 2 items", "ios-share")

    @Test fun eachAttachmentOpensItsOwnDocumentAndOnlyTheRetainedFileOffersExport() {
        val opened = mutableListOf<String>()
        compose.setContent {
            OmnesisTheme {
                NoteHistoryRow(note, { opened.add("note") },
                    ReceiptUi(ShareReceipt("note", "ready", listOf(link, file))), { opened.add(it) })
            }
        }
        compose.onNodeWithText("Shared 2 items").assertDoesNotExist()
        compose.onNodeWithTag("share.item.0").performClick()
        compose.onNodeWithTag("share.item.1").performClick()
        assertEquals(listOf("one", "two"), opened)
        compose.onNodeWithTag("share.options.1").performClick()
        compose.onNodeWithText("Save original").assertExists()
    }

    @Test fun aReceiptCarriesTheSmallCopyOfAPictureAndToleratesOneItCannotRead() {
        val receipt = OmnesisJson.decodeFromString<ShareReceipt>("""
            {"id":"note","status":"ready","items":[
              {"kind":"file","name":"whiteboard.png","status":"ready","preview":{"url":"/documents/one/preview",
               "contentType":"image/jpeg","width":768,"height":576,"capturedAt":"2026-05-02T12:30:00.000Z"}},
              {"kind":"file","name":"plan.png","status":"ready","preview":{"shape":"unknown"}},
              {"kind":"text","name":"Quote","status":"ready"}]}
        """)
        assertEquals(listOf("/documents/one/preview", null, null), receipt.items.map { it.preview?.url })
    }

    @Test fun refreshIsTuckedAwayAndPassesTheExactItemIndexWithoutAPrompt() {
        var request: EnrichShare? = null
        compose.setContent {
            OmnesisTheme {
                ShareReceiptContent(ReceiptUi(ShareReceipt("note", "ready", listOf(file, link)),
                    onEnrich = { request = it })) {}
            }
        }
        compose.onNodeWithText("Refresh content").assertDoesNotExist()
        compose.onNodeWithTag("share.options.1").performClick()
        compose.onNodeWithText("Save original").assertDoesNotExist()
        compose.onNodeWithText("Refresh content").performClick()
        assertEquals(EnrichShare(1, LinkDepth.FULL), request)
    }

    @Test fun receiptDecodingAndLinkTransitionsCoverMixedGatewayVersions() {
        val raw = """{"kind":"url","name":"Workshop","status":"ready","url":"https://example.org","title":"Lighting","documentId":"first","enrich":"metadata","refreshState":"updated","size":125}"""
        val item = OmnesisJson.decodeFromString<ShareResult>(raw)
        assertEquals("Lighting", item.heading())
        assertEquals("first", item.documentId)
        assertEquals(125L, item.size)
        assertEquals(R.string.share_fetch_full, item.linkAction())
        assertEquals(R.string.share_retry, link.copy(refreshState = "failed").linkAction())
        assertEquals(R.string.share_retry, item.copy(status = "unavailable").linkAction())
        assertEquals(R.string.share_enrich, item.copy(enrich = LinkDepth.OFF).linkAction())
        assertNull(link.copy(status = "pending").linkAction())
        assertEquals(R.string.share_refresh, link.linkAction())
        assertEquals(R.string.share_refresh, link.copy(enrich = null, fetchedAt = date).linkAction())
        assertNull(file.linkAction())
    }

    @Test fun choicesRespectSensitiveLinksAndCanBeReset() {
        val preferences = SharePreferences(ApplicationProvider.getApplicationContext())
        val item = ShareItem.Link("https://example.org/read", LinkDepth.METADATA)
        preferences.remember(listOf(DraftItem(item, pickedDepth = true)))
        val saved = preferences.settings.value
        assertEquals(LinkDepth.METADATA, saved.forLink(item.copy(url = "https://example.org/other")))
        assertEquals(LinkDepth.OFF, saved.forLink(item.copy(url = "https://example.org/?token=fictional")))
        preferences.set(ShareOptions())
        assertEquals(LinkDepth.FULL, preferences.settings.value.forLink(item))
    }
}
