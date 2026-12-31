// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.ModelDisplay
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ResolvedAssignment
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.models.IMAGE_EMBEDDER_ROLE
import dev.omnesis.android.ui.models.ModelPickerContent
import dev.omnesis.android.ui.models.ModelsContent
import dev.omnesis.android.ui.models.PictureModelsUi
import dev.omnesis.android.ui.models.sampleModelsOverview
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The work waiting for each model that enriches data, in the list of models and on each model's page. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h860dp-xxhdpi")
class ModelPendingScreenshotTest {
    private fun capture(name: String, dark: Boolean = false, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/model_pending_$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)) { content() }
                }
            }
        }
    }

    private val models = mapOf(
        "embedder" to "Qwen3-Embedding-0.6B",
        IMAGE_EMBEDDER_ROLE to "Qwen3-VL-Embedding-2B",
        IMAGE_CAPTIONER_ROLE to "Qwen3-VL-8B-Instruct",
        "transcriber" to "whisper-large-v3-turbo",
        "ocr" to "dots.ocr",
    )
    private val noAnswer = "The model server does not answer."

    /** Every enriching model on one server, except the roles in [off]; the server does not answer for those in [down]. */
    private fun overview(off: Set<String> = emptySet(), down: Set<String> = emptySet()): ModelsOverview = sampleModelsOverview().let { sample ->
        val chosen = models - off
        val picture = CapabilityMeta(IMAGE_EMBEDDER_ROLE, "Image search", "Finds pictures by what they show.", "image", section = "core")
        sample.copy(
            capabilities = sample.capabilities + picture + picture.copy(role = IMAGE_CAPTIONER_ROLE, title = "Image descriptions"),
            assignmentDisplays = sample.assignmentDisplays - models.keys +
                chosen.mapValues { (role, model) -> ModelDisplay("http", "Studio Northstar", model, available = role !in down, configured = true) },
            inference = sample.inference.copy(
                backends = mapOf(
                    "northstar" to BackendStatus(
                        type = "http", status = "ok", url = "http://example.local:9000/v1",
                        models = models.values.toList(), modelRoles = models.entries.associate { (role, model) -> model to listOf(role) },
                    ),
                ),
                assignments = sample.inference.assignments - models.keys + models.keys.associateWith { role ->
                    when (role) {
                        in off -> ResolvedAssignment("unresolved")
                        in down -> ResolvedAssignment("http", available = false, reason = noAnswer)
                        else -> ResolvedAssignment("http", available = true)
                    }
                },
            ),
            catalog = emptyList(),
            installed = emptyList(),
            activeDownloads = emptyList(),
        )
    }

    private fun documents(state: String, waiting: Int = 1_240) = ModelPending("embedder", waiting, state, "document", 98_000)
    private fun searched(state: String, waiting: Int = 5_600) = ModelPending(IMAGE_EMBEDDER_ROLE, waiting, state, "picture", 9_000)
    private fun described(state: String, waiting: Int = 7_150) = ModelPending(IMAGE_CAPTIONER_ROLE, waiting, state, "picture", 9_000)
    private fun recordings(state: String, waiting: Int = 12) = ModelPending("transcriber", waiting, state, "recording")
    private fun files(state: String, waiting: Int = 3) = ModelPending("ocr", waiting, state, "file")

    // --- The list ---

    @Composable
    private fun List(overview: ModelsOverview, vararg pending: ModelPending) = ModelsContent(
        Loadable.Content(overview), ConnectionState.Connected("d", "Gateway", listOf("admin")), onBack = {}, onRetry = {},
        pending = pending.associateBy { it.role },
    )

    @Composable
    private fun WorkingList() = List(
        overview(), documents("working"), searched("working"), described("working"), recordings("working"), files("working"),
    )

    @Test @Config(qualifiers = "w411dp-h1100dp-xxhdpi")
    fun list_working() = capture("list-working") { WorkingList() }

    @Test @Config(qualifiers = "w411dp-h1100dp-xxhdpi")
    fun list_working_dark() = capture("list-working-dark", dark = true) { WorkingList() }

    @Test @Config(qualifiers = "w411dp-h1100dp-xxhdpi")
    fun list_idle() = capture("list-idle") {
        List(overview(), documents("idle", 0), searched("idle", 0), described("idle", 0), recordings("idle", 0), files("idle", 0))
    }

    @Test @Config(qualifiers = "w411dp-h1100dp-xxhdpi")
    fun list_attention() = capture("list-attention") {
        List(
            overview(off = setOf("transcriber"), down = models.keys - "transcriber"),
            documents("paused"), searched("paused"), described("paused"), recordings("off"), files("paused"),
        )
    }

    @Test @Config(qualifiers = "w411dp-h1100dp-xxhdpi")
    fun older_gateway() = capture("older-gateway") { List(overview()) }

    @Composable
    private fun StartingList() = ModelsContent(
        Loadable.Content(overview(down = setOf("ocr"))), ConnectionState.Connected("d", "Gateway", listOf("admin")),
        onBack = {}, onRetry = {}, starting = setOf("ocr"),
    )

    @Test @Config(qualifiers = "w411dp-h1100dp-xxhdpi")
    fun list_starting() = capture("list-starting") { StartingList() }

    @Test @Config(qualifiers = "w411dp-h1100dp-xxhdpi")
    fun list_starting_dark() = capture("list-starting-dark", dark = true) { StartingList() }

    // --- Each model's page ---

    @Composable
    private fun StartingPage() {
        val overview = overview(down = setOf("ocr"))
        Box(Modifier.padding(top = 32.dp)) {
            ModelPickerContent(overview.capabilities.single { it.role == "ocr" }, overview, currentlyConfigured = true, starting = true)
        }
    }

    @Test fun ocr_starting() = capture("ocr-starting") { StartingPage() }

    @Test fun ocr_starting_dark() = capture("ocr-starting-dark", dark = true) { StartingPage() }

    @Composable
    private fun Page(pending: ModelPending, search: ImageSearchStatus? = null, captions: ImageCaptionsStatus? = null) {
        val off = setOf(pending.role).takeIf { pending.phase == ModelPending.Phase.OFF }.orEmpty()
        val down = setOf(pending.role).takeIf { pending.phase == ModelPending.Phase.PAUSED }.orEmpty()
        val overview = overview(off, down)
        // The room the sheet's handle takes above the page.
        Box(Modifier.padding(top = 32.dp)) {
            ModelPickerContent(
                overview.capabilities.single { it.role == pending.role }, overview, currentlyConfigured = off.isEmpty(),
                imageSearch = search, pictures = PictureModelsUi(captions = captions), pending = pending,
            )
        }
    }

    @Test fun embedder_working() = capture("embedder-working") { Page(documents("working")) }

    @Test fun embedder_paused() = capture("embedder-paused") { Page(documents("paused")) }

    @Test fun embedder_idle() = capture("embedder-idle") { Page(documents("idle", 0)) }

    @Test fun embedder_one() = capture("embedder-one") { Page(documents("working", 1)) }

    private val search = ImageSearchStatus("indexing", models[IMAGE_EMBEDDER_ROLE], images = 9_000, embedded = 3_400, bytes = 540_000_000)

    @Test fun image_search_working() = capture("image-search-working") { Page(searched("working"), search) }

    @Test fun image_search_paused() = capture("image-search-paused") {
        Page(searched("paused"), search.copy(state = "unavailable", reason = noAnswer))
    }

    @Test fun image_search_idle() = capture("image-search-idle") { Page(searched("idle", 0), search.copy(state = "ready", embedded = 9_000)) }

    private val captions = ImageCaptionsStatus("describing", described = 1_850, images = 9_000, model = models[IMAGE_CAPTIONER_ROLE], waiting = 7_150)

    @Test fun descriptions_working() = capture("descriptions-working") { Page(described("working"), captions = captions) }

    @Test fun descriptions_paused() = capture("descriptions-paused") {
        Page(described("paused"), captions = captions.copy(state = "unavailable", reason = noAnswer))
    }

    @Test fun descriptions_idle() = capture("descriptions-idle") {
        Page(described("idle", 0), captions = captions.copy(state = "ready", described = 9_000, waiting = 0))
    }

    @Test fun transcriber_working() = capture("transcriber-working") { Page(recordings("working")) }

    @Test fun transcriber_paused() = capture("transcriber-paused") { Page(recordings("paused")) }

    @Test fun transcriber_idle() = capture("transcriber-idle") { Page(recordings("idle", 0)) }

    @Test fun transcriber_no_model() = capture("transcriber-no-model") { Page(recordings("off")) }

    @Test fun transcriber_off() = capture("transcriber-off") { Page(recordings("off", 0)) }

    @Test fun ocr_working() = capture("ocr-working") { Page(files("working")) }

    @Test fun ocr_paused() = capture("ocr-paused") { Page(files("paused")) }

    @Test fun ocr_idle() = capture("ocr-idle") { Page(files("idle", 0)) }
}
