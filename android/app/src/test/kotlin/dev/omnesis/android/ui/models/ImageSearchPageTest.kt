// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.PictureCopies
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The page of the image search model: how to set one up, reading the pictures again, and the small copies by source. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h1600dp")
class ImageSearchPageTest {
    @get:Rule val compose = createComposeRule()

    private val done = mutableListOf<String>()
    private val opened = mutableListOf<String>()

    private val copies = listOf(
        PictureCopies("gmail:maya.reeves@example.org", images = 1_204, bytes = 92_000_000),
        PictureCopies("photos:phone", images = 1, bytes = 80_000),
        PictureCopies("notes:local"),
    )

    private fun show(search: ImageSearchStatus?, pictures: PictureModelsUi, role: String = IMAGE_EMBEDDER_ROLE) = compose.setContent {
        val browser = object : UriHandler {
            override fun openUri(uri: String) { opened += uri }
        }
        CompositionLocalProvider(LocalUriHandler provides browser) {
            OmnesisTheme(darkTheme = false) {
                ModelPickerContent(
                    cap = CapabilityMeta(role = role, title = "Example", description = "An example.", icon = "image", section = "core"),
                    overview = ModelsOverview(), currentlyConfigured = search != null && search.phase != ImageSearchStatus.Phase.OFF,
                    imageSearch = search, pictures = pictures,
                    pictureActions = PictureModelActions(readAgain = { done += "again" }, deleteCopies = { done += "delete $it" }),
                )
            }
        }
    }

    private val ready = ImageSearchStatus("ready", model = "vision/embed-1", images = 1_205, embedded = 1_205)

    @Test fun without_a_model_the_page_says_how_to_get_one() {
        show(ImageSearchStatus("off"), PictureModelsUi())
        compose.onNodeWithText("1. Start one with vLLM, or get a key from Jina or Voyage.").assertExists()
        compose.onNodeWithText("3. Choose the model.").assertExists()
        compose.onNodeWithText("Show me how").performScrollTo().performClick()
        assertEquals(listOf(IMAGE_SEARCH_GUIDE_URL), opened)
    }

    @Test fun with_a_model_the_steps_are_gone() {
        show(ready, PictureModelsUi())
        compose.onNodeWithTag("models.imageSearch.steps").assertDoesNotExist()
    }

    @Test fun another_model_s_page_has_none_of_it() {
        show(ImageSearchStatus("off"), PictureModelsUi(copies = copies), role = "agent")
        compose.onNodeWithTag("models.imageSearch.steps").assertDoesNotExist()
        compose.onNodeWithTag("models.pictureCopies").assertDoesNotExist()
    }

    @Test fun reading_all_pictures_again_waits_for_a_yes() {
        show(ready, PictureModelsUi(copies = copies))
        compose.onNodeWithTag("models.imageSearch.again").performScrollTo().performClick()
        compose.onNodeWithText("Text search is unaffected.", substring = true).assertIsDisplayed()
        compose.onNodeWithText("paid service", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertTrue(done.isEmpty())
        compose.onNodeWithTag("models.imageSearch.again").performScrollTo().performClick()
        compose.onNodeWithText("Read again").performClick()
        compose.waitForIdle()
        assertEquals(listOf("again"), done)
    }

    @Test fun a_model_elsewhere_may_charge_for_it() {
        show(ready.copy(remote = true, recipient = "api.northstar.example"), PictureModelsUi(copies = copies))
        compose.onNodeWithTag("models.imageSearch.again").performScrollTo().performClick()
        compose.onNodeWithText("A paid service charges for every picture.", substring = true).assertIsDisplayed()
    }

    @Test fun nothing_is_read_again_while_the_model_cannot_or_the_gateway_does_not_say() {
        show(ready.copy(state = "unavailable"), PictureModelsUi(copies = copies))
        compose.onNodeWithTag("models.imageSearch.again").assertDoesNotExist()
    }

    @Test fun an_older_gateway_offers_neither() {
        show(ready, PictureModelsUi(copies = null))
        compose.onNodeWithTag("models.imageSearch.again").assertDoesNotExist()
        compose.onNodeWithTag("models.pictureCopies").assertDoesNotExist()
    }

    @Test fun each_source_with_copies_can_lose_them_after_a_question() {
        show(ready, PictureModelsUi(captions = ImageCaptionsStatus("ready"), copies = copies, deletesCopies = true, sentByDevice = setOf("photos:phone")))
        compose.onNodeWithText("1,204 pictures", substring = true).assertExists()
        compose.onNodeWithTag("models.pictureCopies.notes:local").assertDoesNotExist()

        compose.onNodeWithContentDescription("Delete the small copies of gmail", substring = true).performScrollTo().performClick()
        compose.onNodeWithText("New pictures still get copies", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Image descriptions already written stay.", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertTrue(done.isEmpty())

        compose.onNodeWithTag("models.pictureCopies.delete.photos:phone").performScrollTo().performClick()
        compose.onNodeWithText("New copies are controlled on the device that sends them", substring = true).assertIsDisplayed()
        compose.onNode(hasText("Delete copies") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        assertEquals(listOf("delete photos:phone"), done)
    }

    @Test fun a_gateway_that_cannot_delete_them_still_lists_them() {
        show(ready, PictureModelsUi(copies = copies))
        compose.onNodeWithTag("models.pictureCopies.photos:phone").assertExists()
        compose.onNodeWithText("Delete copies").assertDoesNotExist()
    }

    @Test fun what_came_of_it_is_said_even_when_no_copies_are_left() {
        show(ready, PictureModelsUi(copies = emptyList(), copiesOutcome = PictureModelsUi.CopiesOutcome.Deleted(1)))
        compose.onNodeWithText("1 small copy deleted.").assertExists()
    }

    @Test fun one_answer_is_awaited_at_a_time() {
        show(ready, PictureModelsUi(copies = copies, deletesCopies = true, changingCopies = true))
        compose.onNodeWithTag("models.imageSearch.again").assertIsNotEnabled()
        compose.onNodeWithTag("models.pictureCopies.delete.photos:phone").assertIsNotEnabled()
    }
}
