// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareItem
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
class ShareComposerTest {
    @get:Rule val compose = createComposeRule()
    private val link = ShareItem.Link("https://example.com/watch?t=83", LinkDepth.FULL)
    private var draft by mutableStateOf(ShareDraft("Studio", false, listOf(DraftItem(link))))
    private var saved: Boolean? = null

    private fun launch() {
        compose.setContent { OmnesisTheme { ShareComposer(draft, {}, { draft = it }, { saved = it }) } }
    }

    @Test fun firstSaveDisclosesNetworkAccessAndOffersOfflineSave() {
        launch()
        compose.onNodeWithText("Add a note (optional)").performTextInput("Remember the lights")
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithText("Fetch public details?").assertExists()
        assertEquals("Remember the lights", draft.note)
        assertNull(saved)
        compose.onNodeWithText("Save without enrichment").performClick()
        assertEquals(false, saved)
        assertEquals(LinkDepth.OFF, (draft.withoutEnrichment().single().payload as ShareItem.Link).enrich)
    }

    @Test fun quotedExcerptRemainsSeparateFromOwnerNoteAndImageRequiresATap() {
        var requested = false
        compose.setContent {
            OmnesisTheme { ShareComposer(draft, {}, { draft = it }, { saved = it }, { requested = true }) }
        }
        compose.onNodeWithText("Add context").performClick()
        assertFalse(requested)
        compose.onNodeWithText("Attach a screenshot").performScrollTo().performClick()
        assertTrue(requested)
        compose.onNodeWithText("Add an excerpt").performScrollTo().performClick()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("Quoted text").performScrollTo().performTextInput("The exhibit opens in March")
        assertEquals(ShareItem.Quote("The exhibit opens in March"), draft.items.last().payload)
        assertEquals("", draft.note)
    }

    @Test fun optOutDoesNotMutateFutureDefault() {
        launch()
        compose.onNodeWithText("Enrich this link").performClick()
        compose.onNodeWithText("Save").performClick()
        assertEquals(LinkDepth.OFF, (draft.items.single().payload as ShareItem.Link).enrich)
        assertFalse(draft.needsConfirmation)
        assertEquals(LinkDepth.FULL, draft.options.initial)
    }

    @Test fun imagesDoNotOfferOriginalRetention() {
        draft = draft.copy(items = listOf(DraftItem(ShareItem.Attachment("demo.png", "image/png"))))
        launch()
        compose.onNodeWithText("Keep original on gateway").assertDoesNotExist()
        compose.onNodeWithText("OCR only.", substring = true).assertExists()
    }

    @Test fun audioMustHaveAProcessingOrRetentionChoice() {
        draft = draft.copy(items = listOf(DraftItem(ShareItem.Attachment("demo.mp3", "audio/mpeg"))))
        launch()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("Transcribe audio with gateway dictation").performClick()
        compose.onNodeWithText("Save").performClick()
        assertTrue((draft.items.single().payload as ShareItem.Attachment).transcribe)
        assertNotNull(saved)
    }

    @Test fun timestampsReorderingAndAnnotationLimit() {
        assertEquals(83, offsetSeconds("1:23"))
        assertEquals(604800, offsetSeconds("10080:00"))
        listOf("1:60", "-1:30", "10080:01", "42").forEach { assertNull(offsetSeconds(it)) }
        val quote = DraftItem(ShareItem.Quote("A passage"))
        val mixed = draft.copy(items = draft.items + quote)
        assertEquals(quote, mixed.moveUp(1).items.first())
        assertEquals(quote, mixed.remove(0).items.single())
        assertTrue(draft.copy(note = "x".repeat(8192)).valid)
        assertFalse(draft.copy(note = "x".repeat(8193)).valid)
        assertFalse(draft.remove(0).valid)
        assertFalse(draft.copy(options = ShareOptions(disclosed = true)).needsConfirmation)
        assertTrue(draft.copy(options = ShareOptions(mode = LinkMode.ASK, disclosed = true)).needsConfirmation)
    }
}
