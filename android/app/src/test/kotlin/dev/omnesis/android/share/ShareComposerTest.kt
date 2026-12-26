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
    private var saved = 0

    private fun launch() {
        compose.setContent { OmnesisTheme { ShareComposer(draft, {}, { draft = it }, { saved++ }) } }
    }

    @Test fun firstSaveExplainsChoiceInlineWithoutInterrupting() {
        launch()
        compose.onNodeWithText("Add a note (optional)").performTextInput("Remember the lights")
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithText("Fetch public details?").assertDoesNotExist()
        compose.onNodeWithText("available page text or captions from example.com.", substring = true).assertExists()
        assertEquals("Remember the lights", draft.note)
        assertEquals(1, saved)
    }

    @Test fun quotedExcerptRemainsSeparateFromOwnerNoteAndImageRequiresATap() {
        var requested = false
        compose.setContent {
            OmnesisTheme { ShareComposer(draft, {}, { draft = it }, { saved++ }, { requested = true }) }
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

    @Test fun explicitChoiceAffectsOnlyThisItemInTheDraft() {
        draft = draft.copy(items = draft.items + DraftItem(link.copy(enrich = LinkDepth.METADATA)))
        launch()
        compose.onNodeWithText("Full content").performClick()
        compose.onNodeWithText("Link only").performClick()
        compose.onNodeWithText("Save the link without contacting example.com.").assertExists()
        assertEquals(LinkDepth.OFF, (draft.items.first().payload as ShareItem.Link).enrich)
        assertTrue(draft.items.first().pickedDepth)
        assertFalse(draft.items.last().pickedDepth)
        assertEquals(LinkDepth.METADATA, (draft.items.last().payload as ShareItem.Link).enrich)
    }

    @Test fun imagesDoNotOfferOriginalRetention() {
        draft = draft.copy(items = listOf(DraftItem(ShareItem.Attachment("demo.png", "image/png"))))
        launch()
        compose.onNodeWithText("Keep original on gateway").assertDoesNotExist()
        compose.onNodeWithText("discards the image.", substring = true).assertExists()
    }

    @Test fun audioMustHaveAProcessingOrRetentionChoice() {
        draft = draft.copy(items = listOf(DraftItem(ShareItem.Attachment("demo.mp3", "audio/mpeg"))))
        launch()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("Transcribe audio with gateway dictation").performClick()
        compose.onNodeWithText("Save").performClick()
        assertTrue((draft.items.single().payload as ShareItem.Attachment).transcribe)
        assertEquals(1, saved)
    }

    @Test fun reorderingAndAnnotationLimit() {
        val quote = DraftItem(ShareItem.Quote("A passage"))
        val mixed = draft.copy(items = draft.items + quote)
        assertEquals(quote, mixed.moveUp(1).items.first())
        assertEquals(quote, mixed.remove(0).items.single())
        assertTrue(draft.copy(note = "x".repeat(8192)).valid)
        assertFalse(draft.copy(note = "x".repeat(8193)).valid)
        assertFalse(draft.remove(0).valid)
    }
}
