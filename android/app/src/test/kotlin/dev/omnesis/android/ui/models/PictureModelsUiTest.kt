// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.CatalogEntry
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.InferenceOverview
import dev.omnesis.android.transport.dto.ManifestEntry
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.transport.dto.RecentModelApply
import dev.omnesis.android.transport.dto.RecentModelEntry
import dev.omnesis.android.transport.dto.ResyncContentNote
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What is asked before a model describes pictures, and the sources whose older pictures can be fetched. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h1600dp")
class PictureModelsUiTest {
    @get:Rule val compose = createComposeRule()

    private val capability = CapabilityMeta(
        role = IMAGE_CAPTIONER_ROLE, title = "Image descriptions", description = "Describes pictures in words.", icon = "image", section = "core",
    )

    private fun backend(url: String) = BackendStatus(
        type = "http", status = "ok", url = url, models = listOf("vision"), modelRoles = mapOf("vision" to listOf(IMAGE_CAPTIONER_ROLE)),
    )

    private val overview = ModelsOverview(
        capabilities = listOf(capability),
        inference = InferenceOverview(
            backends = mapOf("northstar" to backend("https://api.northstar.example/v1"), "here" to backend("http://127.0.0.1:9000/v1")),
        ),
    )

    private val done = mutableListOf<String>()

    private fun show(backend: String?, ui: PictureModelsUi, configured: Boolean = false,
        models: ModelsOverview = overview, recent: List<RecentModelEntry> = emptyList(),
    ) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            ModelPickerContent(
                cap = capability, overview = models, recent = recent, currentlyConfigured = configured, previewSelectedBackend = backend,
                pictures = ui,
                pictureActions = PictureModelActions(
                    describeWith = { option, existing -> done += "describe ${option.id} existing=$existing" },
                    redescribe = { done += "again" },
                    describeExisting = { done += "existing" },
                    includeOlder = { done += "include $it" },
                    stopOlder = { done += "stop $it" },
                ),
            )
        }
    }

    private fun choose(option: String) {
        compose.onNodeWithTag("model-option-$option").performScrollTo().performClick()
        compose.waitForIdle()
    }

    @Test fun a_model_elsewhere_names_who_receives_the_pictures_and_counts_those_already_there() {
        show("northstar", PictureModelsUi(ImageCaptionsStatus("off", images = 1_204)))
        choose("northstar/vision")
        compose.onNodeWithText("api.northstar.example will receive", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Your gateway already keeps 1,204 pictures.").assertIsDisplayed()
        assertTrue(done.isEmpty())
        compose.onNodeWithTag("models.imageCaptions.existing").performClick()
        compose.onNodeWithText("Send copies and use").performClick()
        compose.waitForIdle()
        assertEquals(listOf("describe northstar/vision existing=false"), done)
    }

    @Test fun a_model_on_the_gateways_machine_asks_only_about_the_existing_pictures() {
        show("here", PictureModelsUi(ImageCaptionsStatus("off", images = 3)))
        choose("here/vision")
        compose.onNodeWithText("will receive", substring = true).assertDoesNotExist()
        compose.onNode(hasText("Use this model") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        assertEquals(listOf("describe here/vision existing=true"), done)
    }

    @Test fun with_no_pictures_yet_there_is_nothing_to_choose_about_them() {
        show("here", PictureModelsUi(ImageCaptionsStatus("off")))
        choose("here/vision")
        compose.onNodeWithText("can be wrong", substring = true).assertExists()
        compose.onNodeWithTag("models.imageCaptions.existing").assertDoesNotExist()
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertTrue(done.isEmpty())
    }

    private val claude = CatalogEntry("anthropic-api", "anthropic/claude-example", "Claude Example", listOf("agent"))
    private val withClaude = overview.copy(
        catalog = listOf(claude, CatalogEntry("gguf", "northstar-1b", "Northstar 1B", listOf("agent"))),
        installed = listOf(ManifestEntry(id = "northstar-1b")),
    )

    private fun claudeAsksFirst() {
        compose.onNodeWithText("Send small copies of your pictures to Anthropic?").assertIsDisplayed()
        assertTrue(done.isEmpty())
        compose.onNodeWithTag("models.imageCaptions.existing").performClick()
        compose.onNodeWithText("Send copies and use").performClick()
        compose.waitForIdle()
    }

    @Test fun a_claude_model_names_anthropic_and_no_local_chat_model_is_offered() {
        assertTrue(ModelManagement.pickerBackends(IMAGE_CAPTIONER_ROLE, withClaude).none { it.providerId == "local" })
        show("anthropic", PictureModelsUi(ImageCaptionsStatus("off", images = 8)), models = withClaude)
        choose("anthropic/anthropic/claude-example")
        claudeAsksFirst()
        assertEquals(listOf("describe anthropic/anthropic/claude-example existing=false"), done)
    }

    @Test fun a_claude_model_used_before_asks_the_same() {
        val recent = RecentModelEntry(
            assignment = "anthropic/claude-example", providerId = "anthropic", providerLabel = "Anthropic", modelName = "Claude Example",
            apply = RecentModelApply(type = "assign", value = "anthropic/claude-example"),
        )
        show(null, PictureModelsUi(ImageCaptionsStatus("off", images = 8)), models = withClaude, recent = listOf(recent))
        compose.onNodeWithTag("model-recent-anthropic/claude-example").performScrollTo().performClick()
        compose.waitForIdle()
        claudeAsksFirst()
        assertEquals(listOf("describe anthropic/claude-example existing=false"), done)
    }

    @Test fun a_finished_run_says_what_it_described_and_shows_nothing_left_to_do() {
        show(null, PictureModelsUi(ImageCaptionsStatus("ready", described = 40, images = 52, nothing = 12)), configured = true)
        compose.onNodeWithText("40 images described").assertExists()
        compose.onNodeWithText("The model had nothing to say about 12 images.").assertExists()
        compose.onNodeWithText("of 52", substring = true).assertDoesNotExist()
    }

    @Test fun a_run_over_new_pictures_counts_only_those() {
        show(null, PictureModelsUi(ImageCaptionsStatus("describing", described = 2, images = 1_204, describeExisting = false, waiting = 2)), configured = true)
        compose.onNodeWithText("2 of 4 images described").assertExists()
        compose.onNodeWithText("keeps its earlier description", substring = true).assertDoesNotExist()
    }

    @Test fun describing_again_says_the_earlier_descriptions_stay() {
        show(null, PictureModelsUi(ImageCaptionsStatus("describing", images = 52, nothing = 2, waiting = 50, again = 50)), configured = true)
        compose.onNodeWithText("Describing again: 2 of 52 done").assertExists()
        compose.onNodeWithText("Each picture keeps its earlier description until the new one is written.").assertExists()
        compose.onNodeWithText("0 of 52", substring = true).assertDoesNotExist()
    }

    @Test fun pictures_left_out_can_be_described_after_all() {
        show(null, PictureModelsUi(ImageCaptionsStatus("ready", described = 1, images = 9, describeExisting = false)), configured = true)
        compose.onNodeWithTag("models.imageCaptions.describeExisting").performScrollTo().performClick()
        assertEquals(listOf("existing"), done)
    }

    @Test fun describing_all_again_waits_for_a_yes() {
        show(null, PictureModelsUi(ImageCaptionsStatus("ready", described = 9, images = 9)), configured = true)
        compose.onNodeWithText("Describe all again").performScrollTo().performClick()
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertTrue(done.isEmpty())
        compose.onNodeWithText("Describe all again").performScrollTo().performClick()
        compose.onNodeWithText("Describe again").performClick()
        compose.waitForIdle()
        assertEquals(listOf("again"), done)
    }

    private val sources = listOf(
        OlderPictures("gmail:maya.reeves@example.org", narrow = true, state = "offered"),
        OlderPictures("notes:local", narrow = false, state = "offered", note = ResyncContentNote.WHOLE_SOURCE),
        OlderPictures("chat:local", narrow = true, state = "running", seen = 40, added = 12),
    )

    @Test fun each_source_is_started_on_its_own_and_says_when_it_is_read_whole() {
        show(null, PictureModelsUi(older = sources), configured = true)
        compose.onAllNodesWithText("whole source is read again", substring = true).fetchSemanticsNodes().let { assertEquals(1, it.size) }
        compose.onAllNodesWithText("Include older pictures")[1].performScrollTo().performClick()
        compose.onNodeWithText("40 pictures checked, 12 added").assertExists()
        compose.onNodeWithText("Stop").performScrollTo().performClick()
        assertEquals(listOf("include notes:local", "stop chat:local"), done)
    }

    @Test fun a_source_read_whole_says_so_and_cannot_be_stopped() {
        show(null, PictureModelsUi(older = listOf(OlderPictures("notes:local", narrow = false, state = "running", seen = 40))), configured = true)
        compose.onNodeWithText("40 pictures checked, 0 added").assertExists()
        compose.onNodeWithText("The whole source is read again. This can take long.").assertExists()
        compose.onNodeWithText("Stop").assertDoesNotExist()
        compose.onNodeWithText("Include older pictures").assertDoesNotExist()
    }

    @Test fun pictures_that_could_not_be_fetched_can_be_tried_again() {
        val done = OlderPictures("chat:local", narrow = true, state = "done", seen = 40, added = 38, failed = 2)
        show(null, PictureModelsUi(older = listOf(done, OlderPictures("gmail:a", narrow = true, state = "done", added = 5))), configured = true)
        compose.onNodeWithText("Done. 38 pictures added.").assertExists()
        compose.onNodeWithText("2 pictures could not be fetched.").assertExists()
        compose.onNodeWithText("Done. 5 pictures added.").assertExists()
        // The one that missed nothing has no button.
        compose.onNodeWithText("Try again").performScrollTo().performClick()
        assertEquals(listOf("include chat:local"), this.done)
    }

    @Test fun a_paused_source_says_why_nothing_moves_and_can_still_be_stopped() {
        show(null, PictureModelsUi(older = listOf(OlderPictures("chat:local", narrow = true, state = "waiting", paused = true))), configured = true)
        compose.onNodeWithText("The source is paused. This continues when you resume it.").assertExists()
        compose.onNodeWithText("Waiting to start").assertDoesNotExist()
        compose.onNodeWithText("Stop").assertExists()
    }

    @Test fun what_can_be_missed_is_said_before_starting() {
        val notes = listOf(ResyncContentNote.MAY_MISS_INLINE, ResyncContentNote.MAY_MISS_EXPIRED, "from-a-newer-gateway")
        show(null, PictureModelsUi(older = notes.map { OlderPictures("mail:$it", narrow = true, state = "offered", note = it) }), configured = true)
        compose.onNodeWithText("Pictures placed inside the text of a message can be missed.").assertExists()
        compose.onNodeWithText("Pictures the service no longer keeps cannot be fetched.").assertExists()
        assertEquals(3, compose.onAllNodesWithText("Include older pictures").fetchSemanticsNodes().size)
    }

    @Test fun one_answer_is_awaited_at_a_time() {
        show(null, PictureModelsUi(older = sources, asking = "notes:local"), configured = true)
        compose.onAllNodesWithText("Include older pictures")[0].assertIsNotEnabled()
        compose.onNodeWithText("Stop").assertIsNotEnabled()
    }

    @Test fun older_pictures_wait_for_a_model() {
        show(null, PictureModelsUi(older = sources), configured = false)
        compose.onNodeWithTag("models.olderPictures").assertDoesNotExist()
    }
}
