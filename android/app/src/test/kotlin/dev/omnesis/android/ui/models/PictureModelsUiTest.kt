// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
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
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.CatalogEntry
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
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
                    retryFailed = { done += "failed" },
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
        compose.onNodeWithText("Describe the 1,204 existing pictures too").assertIsDisplayed()
        compose.onNodeWithText("A paid service charges for every picture.").assertIsDisplayed()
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
        compose.onNodeWithText("Describe the 3 existing pictures too").assertIsDisplayed()
        compose.onNodeWithText("They come from", substring = true).assertDoesNotExist()
        compose.onNodeWithText("paid service", substring = true).assertDoesNotExist()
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
        compose.onNodeWithText("40 pictures described").assertExists()
        compose.onNodeWithText("The model had nothing to say about 12 pictures.").assertExists()
        compose.onNodeWithText("of 52", substring = true).assertDoesNotExist()
    }

    @Test fun a_run_over_new_pictures_counts_only_those() {
        show(null, PictureModelsUi(ImageCaptionsStatus("describing", described = 2, images = 1_204, describeExisting = false, waiting = 2)), configured = true)
        compose.onNodeWithText("2 of 4 pictures described").assertExists()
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
        compose.onNodeWithText("Read all of notes again?").assertIsDisplayed()
        compose.onNodeWithText("This can take long and cannot be stopped, only paused in Sources. Nothing is deleted.").assertIsDisplayed()
        assertTrue(done.isEmpty())
        compose.onNodeWithText("Read again").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("40 pictures checked, 12 added").assertExists()
        compose.onNodeWithText("Stop").performScrollTo().performClick()
        assertEquals(listOf("include notes:local", "stop chat:local"), done)
    }

    @Test fun the_question_names_which_of_two_accounts_is_read_whole() {
        val accounts = listOf("owner@example.com", "studio@example.org")
        show(null, PictureModelsUi(older = accounts.map { OlderPictures("imap:$it", narrow = false, state = "offered") }), configured = true)
        accounts.forEachIndexed { index, account ->
            compose.onAllNodesWithText("Include older pictures")[index].performScrollTo().performClick()
            compose.onNodeWithText("Read all of imap ($account) again?").assertIsDisplayed()
            compose.onNodeWithText("Read again").performClick()
            compose.waitForIdle()
        }
        assertEquals(accounts.map { "include imap:$it" }, done)
    }

    @Test fun new_pictures_are_said_to_be_included_once_a_model_is_chosen() {
        show(null, PictureModelsUi(older = sources), configured = true)
        compose.onNodeWithText("New pictures are included automatically. Pictures from before need to be fetched again from each source.").assertExists()
    }

    @Test fun without_a_model_older_pictures_say_what_fetching_them_brings() {
        val embedder = capability.copy(role = "image-embedder", title = "Image search")
        val off = "Fetching older pictures gives them a small copy. They become searchable or described once you choose a model."
        var ui by mutableStateOf(PictureModelsUi(ImageCaptionsStatus("off"), older = sources))
        compose.setContent {
            OmnesisTheme(darkTheme = false) { ModelPickerContent(embedder, overview, currentlyConfigured = false, pictures = ui) }
        }
        compose.onNodeWithText(off).assertExists()
        // Descriptions alone read them too.
        ui = ui.copy(captions = ImageCaptionsStatus("ready"))
        compose.waitForIdle()
        compose.onNodeWithText(off).assertDoesNotExist()
        compose.onNodeWithText("New pictures are included automatically.", substring = true).assertExists()
    }

    @Test fun a_source_read_whole_says_so_and_cannot_be_stopped() {
        show(null, PictureModelsUi(older = listOf(OlderPictures("notes:local", narrow = false, state = "running", seen = 40))), configured = true)
        compose.onNodeWithText("40 pictures checked, 0 added").assertExists()
        compose.onNodeWithText("The whole source is read again. This can take long.").assertExists()
        compose.onNodeWithText("This source is read in one go and can’t be stopped.").assertExists()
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

    @Test fun pictures_gone_for_good_are_told_from_those_to_try_again() {
        val some = OlderPictures("chat:local", narrow = true, state = "done", added = 38, failed = 5, gone = 3)
        var row by mutableStateOf(some)
        compose.setContent {
            OmnesisTheme(darkTheme = false) { OlderPicturesSection(listOf(row), null, null, SourceCatalog(), {}, {}) }
        }
        compose.onNodeWithText("2 pictures could not be fetched.").assertExists()
        compose.onNodeWithText("3 pictures are no longer available.").assertExists()
        compose.onNodeWithText("Try again").assertExists()

        compose.runOnIdle { row = some.copy(failed = 1, gone = 1, note = ResyncContentNote.MAY_MISS_CLOUD_ONLY) }
        compose.waitForIdle()
        compose.onNodeWithText("Done. 38 pictures added.").assertExists()
        compose.onNodeWithText("1 picture is no longer available.").assertExists()
        compose.onNodeWithText("could not be fetched", substring = true).assertDoesNotExist()
        compose.onNodeWithText("in the cloud", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Try again").assertDoesNotExist()

        // A reading that stopped early can always be tried again.
        compose.runOnIdle { row = some.copy(state = "failed", failed = 3) }
        compose.waitForIdle()
        compose.onNodeWithText("3 pictures are no longer available.").assertExists()
        compose.onNodeWithText("could not be fetched", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Try again").assertExists()
    }

    private val search = ImageSearchStatus("ready", recipient = "ai.example.com")
    private val captions = ImageCaptionsStatus("ready", recipient = "api.northstar.example")

    @Test fun the_pages_of_both_models_name_everyone_the_fetched_pictures_are_sent_to() {
        var role by mutableStateOf(IMAGE_CAPTIONER_ROLE)
        var searching by mutableStateOf(search)
        var describing by mutableStateOf(captions)
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                ModelPickerContent(
                    capability.copy(role = role), overview, currentlyConfigured = true, imageSearch = searching,
                    pictures = PictureModelsUi(captions = describing, older = sources),
                )
            }
        }
        val both = "Fetched pictures are sent to ai.example.com and api.northstar.example, like new ones."
        for (page in listOf(IMAGE_CAPTIONER_ROLE, IMAGE_EMBEDDER_ROLE)) {
            compose.runOnIdle { role = page }
            compose.waitForIdle()
            compose.onNodeWithText(both).assertExists()
        }
        compose.runOnIdle { describing = captions.copy(recipient = "ai.example.com") }
        compose.waitForIdle()
        compose.onNodeWithText("Fetched pictures are sent to ai.example.com, like new ones.").assertExists()
        compose.runOnIdle {
            searching = search.copy(state = "off")
            describing = captions.copy(recipient = null)
        }
        compose.waitForIdle()
        compose.onNodeWithText("Fetched pictures are sent", substring = true).assertDoesNotExist()
    }

    @Test fun the_existing_pictures_name_their_sources_each_once() {
        val from = listOf("chat:a@example.com", "chat:b@example.com", "notes:local")
        show("here", PictureModelsUi(ImageCaptionsStatus("off", images = 3, sources = from)))
        choose("here/vision")
        compose.onNodeWithText("They come from chat and notes.").assertIsDisplayed()
    }

    @Test fun a_paused_source_says_why_nothing_moves_and_can_still_be_stopped() {
        show(null, PictureModelsUi(older = listOf(OlderPictures("chat:local", narrow = true, state = "waiting", paused = true))), configured = true)
        compose.onNodeWithText("The source is paused. This continues when you resume it.").assertExists()
        compose.onNodeWithText("Waiting to start").assertDoesNotExist()
        compose.onNodeWithText("Stop").assertExists()
    }

    @Test fun what_can_be_missed_is_said_before_starting() {
        val notes = listOf(ResyncContentNote.MAY_MISS_INLINE, ResyncContentNote.MAY_MISS_EXPIRED, ResyncContentNote.MAY_MISS_CLOUD_ONLY, "from-a-newer-gateway")
        show(null, PictureModelsUi(older = notes.map { OlderPictures("mail:$it", narrow = true, state = "offered", note = it) }), configured = true)
        compose.onNodeWithText("Pictures placed inside the text of a message can be missed.").assertExists()
        compose.onNodeWithText("Pictures the service no longer keeps cannot be fetched.").assertExists()
        compose.onNodeWithText("Files that are only in the cloud, not on the computer, can’t be fetched.").assertExists()
        assertEquals(4, compose.onAllNodesWithText("Include older pictures").fetchSemanticsNodes().size)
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

    @Test fun one_picture_already_there_is_spoken_of_as_one() {
        show("here", PictureModelsUi(ImageCaptionsStatus("off", images = 1)))
        choose("here/vision")
        compose.onNodeWithText("Describe the 1 existing picture too").assertIsDisplayed()
    }

    private val again = "models.imageCaptions.again"

    @Test fun describing_all_again_is_offered_only_once_it_is_done() {
        var status by mutableStateOf(ImageCaptionsStatus("ready", described = 9, images = 9))
        compose.setContent {
            OmnesisTheme(darkTheme = false) { ImageCaptionsProgress(status, busy = false, {}, {}, {}) }
        }
        compose.onNodeWithTag(again).assertExists()
        for (other in listOf(
            ImageCaptionsStatus("describing", described = 3, images = 9, waiting = 6),
            ImageCaptionsStatus("unavailable", described = 3, images = 9),
            ImageCaptionsStatus("off", images = 9),
            ImageCaptionsStatus("ready"),
        )) {
            compose.runOnIdle { status = other }
            compose.waitForIdle()
            compose.onNodeWithTag(again).assertDoesNotExist()
        }
    }

    @Test fun failed_pictures_are_tried_again_without_asking() {
        show(null, PictureModelsUi(ImageCaptionsStatus("ready", described = 7, images = 9, failed = 2, retriesFailed = true)), configured = true)
        compose.onNodeWithText("The model could not describe 2 pictures.").assertExists()
        compose.onNodeWithText("Try these again").performScrollTo().performClick()
        assertEquals(listOf("failed"), done)
    }

    @Test fun failed_pictures_wait_for_the_others_and_for_a_gateway_that_can_retry_them() {
        var status by mutableStateOf(ImageCaptionsStatus("ready", described = 7, images = 9, failed = 2))
        compose.setContent {
            OmnesisTheme(darkTheme = false) { ImageCaptionsProgress(status, busy = false, {}, {}, {}) }
        }
        compose.onNodeWithText("Try these again").assertDoesNotExist()
        compose.runOnIdle { status = ImageCaptionsStatus("describing", described = 3, images = 9, failed = 2, waiting = 4, retriesFailed = true) }
        compose.waitForIdle()
        compose.onNodeWithText("The model could not describe 2 pictures.").assertExists()
        compose.onNodeWithText("Try these again").assertDoesNotExist()
    }

    @Test fun a_model_that_does_not_answer_says_the_gateway_goes_on_by_itself_then_how_far_it_got_and_why() {
        show(null, PictureModelsUi(ImageCaptionsStatus("unavailable", described = 40, images = 52, reason = "The model server does not answer.")), configured = true)
        fun top(text: String) = compose.onNodeWithText(text).getUnclippedBoundsInRoot().top
        val lead = top("Pictures can’t be described right now. Your gateway will try again by itself.")
        val count = top("40 of 52 pictures described")
        assertTrue(lead < count)
        assertTrue(count < top("The model server does not answer."))
    }

    @Test fun describing_the_existing_pictures_later_names_the_cost_only_of_a_service() {
        var status by mutableStateOf(ImageCaptionsStatus("ready", described = 1, images = 9, describeExisting = false, recipient = "api.northstar.example"))
        compose.setContent {
            OmnesisTheme(darkTheme = false) { ImageCaptionsProgress(status, busy = false, {}, {}, {}) }
        }
        compose.onNodeWithText("A paid service charges for every picture.").assertExists()
        compose.runOnIdle { status = status.copy(recipient = null) }
        compose.waitForIdle()
        compose.onNodeWithText("A paid service charges for every picture.").assertDoesNotExist()
    }

    @Test fun a_failed_press_is_explained_in_its_own_source_s_row() {
        show(null, PictureModelsUi(older = sources, olderError = PictureModelsUi.OlderError("gmail:maya.reeves@example.org", "The computer is asleep")), configured = true)
        val error = compose.onNodeWithText("The computer is asleep").getUnclippedBoundsInRoot()
        assertTrue(error.top > compose.onNodeWithText("maya.reeves@example.org").getUnclippedBoundsInRoot().top)
        assertTrue(error.bottom < compose.onAllNodesWithText("Include older pictures")[1].getUnclippedBoundsInRoot().top)
    }

    @Test fun a_failed_change_to_the_descriptions_is_explained_among_them() {
        show(null, PictureModelsUi(ImageCaptionsStatus("ready", described = 9, images = 9), older = sources, captionsError = "The computer is asleep"), configured = true)
        val error = compose.onNodeWithText("The computer is asleep").getUnclippedBoundsInRoot()
        assertTrue(error.top > compose.onNodeWithTag(again).getUnclippedBoundsInRoot().top)
        assertTrue(error.bottom < compose.onNodeWithTag("models.olderPictures").getUnclippedBoundsInRoot().top)
    }

    @Test fun that_nothing_is_deleted_is_said_once_before_the_sources() {
        show(null, PictureModelsUi(older = sources), configured = true)
        val said = compose.onNodeWithText("Nothing is deleted.", substring = true).getUnclippedBoundsInRoot()
        assertTrue(said.bottom < compose.onNodeWithText("maya.reeves@example.org").getUnclippedBoundsInRoot().top)
    }

    private val phones = "Phone photos catch up by themselves"

    @Test fun with_no_source_to_read_again_only_the_phones_are_spoken_of() {
        show(null, PictureModelsUi(older = emptyList()), configured = true)
        compose.onNodeWithText(phones, substring = true).assertExists()
        compose.onNodeWithText("Pictures from before", substring = true).assertDoesNotExist()
    }

    @Test fun a_gateway_that_cannot_read_a_source_again_for_its_pictures_says_nothing_of_it() {
        show(null, PictureModelsUi(older = null), configured = true)
        compose.onNodeWithText(phones, substring = true).assertDoesNotExist()
    }

    @Test fun clearing_the_model_says_what_becomes_of_the_descriptions() {
        show(null, PictureModelsUi(), configured = true)
        compose.onNodeWithText("If you turn this off, new pictures get no description. Descriptions already written stay.").assertExists()
    }

    @Test fun a_source_looked_through_for_pictures_alone_starts_on_one_press() {
        show(null, PictureModelsUi(older = sources), configured = true)
        compose.onAllNodesWithText("Include older pictures")[0].performScrollTo().performClick()
        assertEquals(listOf("include gmail:maya.reeves@example.org"), done)
    }

    @Test fun reading_all_of_a_source_can_be_declined_also_when_trying_again() {
        show(null, PictureModelsUi(older = listOf(OlderPictures("notes:local", state = "failed", seen = 4))), configured = true)
        compose.onNodeWithText("Try again").performScrollTo().performClick()
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Read again").assertDoesNotExist()
        assertTrue(done.isEmpty())
    }

    @Test fun a_reading_that_stopped_early_says_why_when_the_gateway_does() {
        val stopped = OlderPictures("chat:local", narrow = true, state = "failed", seen = 40, added = 12)
        show(null, PictureModelsUi(older = listOf(stopped, stopped.copy("mail:local", reason = "The service is offline."))), configured = true)
        compose.onNodeWithText("It stopped before the end. What it brought stays.").assertExists()
        compose.onNodeWithText("It stopped before the end: The service is offline.").assertExists()
        compose.onNodeWithText("The pictures already fetched are kept.").assertExists()
    }

    @Test fun the_consent_for_image_search_elsewhere_names_the_cost() {
        compose.setContent { OmnesisTheme(darkTheme = false) { RemoteImageModelDialog("api.northstar.example", {}, {}) } }
        compose.onNodeWithText("A paid service charges for every picture.").assertIsDisplayed()
    }
}
