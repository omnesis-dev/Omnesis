// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.Loadable
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.flow.MutableStateFlow
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the list of models and each model's page say about the work that waits. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h2400dp")
class ModelPendingUiTest {
    @get:Rule val compose = createComposeRule()

    private val note = "Files are read while each source syncs. Files in items a source has not reached yet are not counted."
    private val goesOn = "Work continues when the model is available again."
    private val bar = SemanticsMatcher.keyIsDefined(SemanticsProperties.ProgressBarRangeInfo)

    private var pending by mutableStateOf<ModelPending?>(null)

    private fun change(to: ModelPending?) {
        compose.runOnIdle { pending = to }
        compose.waitForIdle()
    }

    private fun exists(text: String) = compose.onNodeWithText(text).assertExists()

    private fun absent(text: String) = compose.onNodeWithText(text, substring = true).assertDoesNotExist()

    // --- The page ---

    private fun showSection() = compose.setContent {
        OmnesisTheme(darkTheme = false) { pending?.let { ModelPendingSection(it, "Embedder") } }
    }

    @Test fun work_under_way_says_how_much_waits_and_how_much_is_done() {
        showSection()
        change(ModelPending("embedder", 1_240, "working", "document", 98_000))
        exists("1,240 documents waiting")
        exists("96,760 of 98,000 done")
        compose.onNode(bar).assertContentDescriptionEquals("Embedder").assert(hasStateDescription("96,760 of 98,000 done"))
        absent(goesOn)
        change(ModelPending("embedder", 1, "working", "document", 98_000))
        exists("1 document waiting")
    }

    @Test fun without_a_total_there_is_a_number_and_no_bar() {
        showSection()
        change(ModelPending("transcriber", 12, "working", "recording"))
        exists("12 recordings waiting")
        absent("done")
        compose.onNode(bar).assertDoesNotExist()
        absent(note)
    }

    @Test fun held_up_work_says_that_it_goes_on() {
        showSection()
        change(ModelPending("embedder", 1_240, "paused", "document", 98_000))
        exists("1,240 documents waiting")
        exists("96,760 of 98,000 done")
        exists(goesOn)
    }

    @Test fun work_whose_service_was_removed_does_not_say_that_it_goes_on() {
        compose.setContent {
            OmnesisTheme(darkTheme = false) { pending?.let { ModelPendingSection(it, "Embedder", needsOwner = true) } }
        }
        change(ModelPending("embedder", 1_240, "paused", "document", 98_000))
        exists("1,240 documents waiting")
        absent(goesOn)
    }

    @Test fun with_nothing_to_do_it_says_so_also_in_a_state_it_does_not_know() {
        showSection()
        for (state in listOf("idle", "working", "resting")) {
            change(ModelPending("embedder", 0, state, "document", 98_000))
            exists("Nothing waiting")
            compose.onNode(bar).assertDoesNotExist()
        }
    }

    @Test fun without_a_model_only_waiting_work_is_spoken_of() {
        showSection()
        change(ModelPending("transcriber", 12, "off", "recording"))
        exists("12 recordings waiting for a model")
        change(ModelPending("ocr", 1, "off", "file"))
        exists("1 file waiting for a model")
        absent(note)
        change(ModelPending("transcriber", 0, "off", "recording"))
        compose.onNodeWithTag("models.pending").assertDoesNotExist()
    }

    @Test fun files_say_which_are_not_counted_whatever_the_model_does() {
        showSection()
        for (state in listOf("working", "paused", "idle")) {
            change(ModelPending("ocr", if (state == "idle") 0 else 3, state, "file"))
            exists(note)
        }
    }

    @Test fun every_unit_has_its_word() {
        showSection()
        for ((unit, words) in mapOf("document" to "documents", "picture" to "pictures", "recording" to "recordings", "file" to "files", "page" to "items")) {
            change(ModelPending("embedder", 2, "working", unit))
            exists("2 $words waiting")
            change(ModelPending("embedder", 2, "off", unit))
            exists("2 $words waiting for a model")
        }
    }

    @Test
    @Config(qualifiers = "ru-rRU-w411dp-h2400dp")
    fun russian_counts_in_its_own_plurals() {
        showSection()
        for ((count, words) in mapOf(1 to "1 документ ждёт", 3 to "3 документа ждут", 12 to "12 документов ждут", 21 to "21 документ ждёт")) {
            change(ModelPending("embedder", count, "working", "document"))
            compose.onNodeWithText(words, substring = true).assertExists()
        }
    }

    // --- The pages about pictures ---

    private val describer = CapabilityMeta(IMAGE_CAPTIONER_ROLE, "Image descriptions", "Describes pictures.", "image", section = "core")
    private val searcher = describer.copy(role = IMAGE_EMBEDDER_ROLE, title = "Image search")

    private fun showPictures(cap: CapabilityMeta, search: ImageSearchStatus? = null, captions: ImageCaptionsStatus? = null) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            ModelPickerContent(
                cap, sampleModelsOverview(), currentlyConfigured = true, imageSearch = search,
                pictures = PictureModelsUi(captions = captions), pending = pending,
            )
        }
    }

    @Test fun image_search_counts_what_waits_and_keeps_the_rest_of_its_page() {
        val today = "3,400 of 9,000 pictures searchable on your gateway, from all sources"
        showPictures(searcher, ImageSearchStatus("indexing", images = 9_000, embedded = 3_400, failed = 3, servingPrevious = true))
        exists(today)
        val kept = listOf("The model could not read 3 pictures.")
        kept.forEach(::exists)
        change(ModelPending(IMAGE_EMBEDDER_ROLE, 5_600, "working", "picture", 9_000))
        absent(today)
        exists("5,600 pictures waiting")
        exists("3,400 of 9,000 done")
        kept.forEach(::exists)
        assertEquals("one bar", 1, compose.onAllNodes(bar).fetchSemanticsNodes().size)
        change(null)
        exists(today)
    }

    @Test fun finished_pictures_keep_their_own_sentence() {
        showPictures(searcher, ImageSearchStatus("ready", images = 9_000, embedded = 9_000))
        change(ModelPending(IMAGE_EMBEDDER_ROLE, 0, "idle", "picture", 9_000))
        exists("9,000 pictures searchable on your gateway, from all sources")
        absent("waiting")
    }

    @Test fun descriptions_that_stopped_say_why_and_then_what_waits() {
        showPictures(describer, captions = ImageCaptionsStatus("unavailable", described = 1_850, images = 9_000, waiting = 7_150, reason = "The model server does not answer."))
        exists("1,850 of 9,000 pictures described")
        change(ModelPending(IMAGE_CAPTIONER_ROLE, 7_150, "paused", "picture", 9_000))
        exists("Pictures can’t be described right now. Your gateway will try again by itself.")
        exists("The model server does not answer.")
        exists("7,150 pictures waiting")
        exists("1,850 of 9,000 done")
        // The first sentence says already that the gateway tries again.
        absent(goesOn)
        absent("pictures described")
    }

    @Test fun pictures_whose_service_was_removed_only_ask_for_another_model() {
        showPictures(describer, captions = ImageCaptionsStatus("unavailable", described = 1_850, images = 9_000, waiting = 7_150, reason = "Unknown backend.", reasonCode = "service_removed"))
        change(ModelPending(IMAGE_CAPTIONER_ROLE, 7_150, "paused", "picture", 9_000))
        exists("Pictures can’t be described right now.")
        exists(REMOVED_BACKEND_WORDS)
        absent("try again by itself")
        absent(goesOn)
    }

    @Test fun image_search_whose_service_was_removed_only_asks_for_another_model() {
        showPictures(searcher, ImageSearchStatus("unavailable", images = 9_000, embedded = 3_400, reason = "Unknown backend.", reasonCode = "service_removed"))
        change(ModelPending(IMAGE_EMBEDDER_ROLE, 5_600, "paused", "picture", 9_000))
        exists(REMOVED_BACKEND_WORDS)
        exists("5,600 pictures waiting")
        absent(goesOn)
    }

    @Test fun descriptions_written_again_still_say_that_the_earlier_ones_stay() {
        showPictures(describer, captions = ImageCaptionsStatus("describing", images = 52, waiting = 50, nothing = 2, again = 50))
        change(ModelPending(IMAGE_CAPTIONER_ROLE, 50, "working", "picture", 52))
        exists("50 pictures waiting")
        exists("Each picture keeps its earlier description until the new one is written.")
        absent("Describing again")
    }

    @Test fun pictures_without_a_model_say_what_is_kept_and_what_waits() {
        showPictures(describer, captions = ImageCaptionsStatus("off", images = 9_000))
        change(ModelPending(IMAGE_CAPTIONER_ROLE, 9_000, "off", "picture", 9_000))
        exists("9,000 pictures waiting for a model")
        compose.onNode(bar).assertDoesNotExist()
    }

    @Test fun work_on_pictures_that_starts_or_ends_is_counted_again_at_once() {
        val reads = AtomicInteger()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                reads.incrementAndGet()
                return MockResponse().setBody("""{"roles":[]}""")
            }
        }
        server.start()
        try {
            val admin = AdminClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))
            val never = 600_000L
            val vm = ModelPendingViewModel({ admin }, MutableStateFlow(true), busyPollMs = never, idlePollMs = never)
            var search by mutableStateOf(ImageSearchStatus("ready", images = 9, embedded = 9))
            var captions by mutableStateOf(ImageCaptionsStatus("ready", images = 9, described = 9))
            compose.setContent { FollowModelPending(vm, emptyMap(), search, PictureModelsUi(captions)) }
            fun readsAre(count: Int) {
                compose.waitForIdle()
                compose.waitUntil(10_000) { reads.get() == count }
            }
            readsAre(1)
            compose.runOnIdle { captions = captions.copy(state = "describing", described = 0, waiting = 9) }
            readsAre(2)
            compose.runOnIdle { captions = captions.copy(described = 4, waiting = 5) }
            compose.waitForIdle()
            assertEquals("progress alone is left to the poll", 2, reads.get())
            compose.runOnIdle { captions = captions.copy(state = "ready", described = 9, waiting = 0) }
            readsAre(3)
            compose.runOnIdle { search = search.copy(state = "indexing", embedded = 0) }
            readsAre(4)
        } finally {
            server.shutdown()
        }
    }

    @Test fun a_picture_page_whose_status_is_not_known_yet_says_what_waits() {
        showPictures(describer)
        change(ModelPending(IMAGE_CAPTIONER_ROLE, 7_150, "working", "picture", 9_000))
        exists("7,150 pictures waiting")
    }

    // --- The list ---

    private var listed by mutableStateOf<Map<String, ModelPending>>(emptyMap())

    private fun showList() = compose.setContent {
        val overview = sampleModelsOverview().let { it.copy(capabilities = it.capabilities + searcher + describer) }
        OmnesisTheme(darkTheme = false) {
            ModelsContent(
                Loadable.Content(overview), ConnectionState.Connected("d", "Gateway", listOf("admin")), onBack = {}, onRetry = {},
                imageSearch = ImageSearchStatus("indexing", images = 9_000, embedded = 3_400), pending = listed,
            )
        }
    }

    private fun list(vararg entries: ModelPending) {
        compose.runOnIdle { listed = entries.associateBy { it.role } }
        compose.waitForIdle()
    }

    private fun waitingLines() = compose.onAllNodesWithText("waiting", substring = true).fetchSemanticsNodes().size

    @Test fun the_list_says_what_waits_for_each_model_and_nothing_where_nothing_does() {
        showList()
        list(
            ModelPending("embedder", 1_240, "working", "document", 98_000),
            ModelPending(IMAGE_EMBEDDER_ROLE, 5_600, "paused", "picture", 9_000),
            ModelPending(IMAGE_CAPTIONER_ROLE, 0, "idle", "picture", 9_000),
            ModelPending("transcriber", 12, "off", "recording"),
            ModelPending("ocr", 0, "off", "file"),
        )
        fun says(text: String) = compose.onNodeWithText(text, substring = true).assertExists()
        says("1,240 documents waiting")
        says("5,600 pictures waiting")
        says("12 recordings waiting for a model")
        assertEquals(3, waitingLines())
        absent("Nothing waiting")
        absent("done")
    }

    @Test fun a_gateway_that_does_not_count_adds_nothing_to_the_list() {
        showList()
        assertEquals(0, waitingLines())
        compose.onNodeWithText("Local · nomic-embed-text-v1.5", substring = true).assertExists()
    }
}
