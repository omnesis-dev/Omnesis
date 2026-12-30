// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.ResyncOffer
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.transport.dto.PictureCopies
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncContentNote
import dev.omnesis.android.transport.dto.ResyncContentOffer
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.ui.models.DescribeAgainDialog
import dev.omnesis.android.ui.models.DescribeImagesDialog
import dev.omnesis.android.ui.models.IMAGE_EMBEDDER_ROLE
import dev.omnesis.android.ui.models.ModelPickerContent
import dev.omnesis.android.ui.models.PictureModelActions
import dev.omnesis.android.ui.models.PictureModelsUi
import dev.omnesis.android.ui.models.sampleModelsOverview
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.sources.ResyncSheetBody
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The model that describes pictures, and fetching pictures from before the gateway kept small copies. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h1400dp-xxhdpi")
class PictureModelsScreenshotTest {
    private val catalog = SourceCatalog().apply {
        val names = listOf("gmail" to "Gmail", "whatsapp" to "WhatsApp", "notion" to "Notion", "google-drive" to "Google Drive")
        runBlocking { load({ names.map { (type, name) -> SerializedDescriptor(typeId = type, name = name) } }, { emptyMap() }) }
    }

    private fun capture(name: String, dark: Boolean = false, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/picture_models_$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)) { content() }
                }
            }
        }
    }

    private val captioner = CapabilityMeta(
        role = IMAGE_CAPTIONER_ROLE, title = "Image descriptions", description = "Writes a description of each picture, so it is found by what it shows.",
        icon = "image", section = "core",
    )
    private val embedder = captioner.copy(role = IMAGE_EMBEDDER_ROLE, title = "Image search", description = "Finds photos and picture attachments by what they show.")

    private val overview = sampleModelsOverview().let { it.copy(capabilities = it.capabilities + captioner + embedder) }

    @Composable
    private fun Captioner(status: ImageCaptionsStatus, older: List<OlderPictures>? = null) = ModelPickerContent(
        cap = captioner, overview = overview, currentlyConfigured = status.phase != ImageCaptionsStatus.Phase.OFF,
        pictures = PictureModelsUi(captions = status, older = older), pictureActions = PictureModelActions(catalog),
    )

    private val describing = ImageCaptionsStatus(
        "describing", described = 1_240, images = 5_787, model = "northstar/vision-2", recipient = "api.northstar.example", nothing = 12, waiting = 4_532, failed = 3,
    )

    @Test fun describing() = capture("describing") { Captioner(describing) }

    @Test fun describing_dark() = capture("describing_dark", dark = true) { Captioner(describing) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun describing_german() = capture("describing_german") { Captioner(describing.copy(described = 40, describeExisting = false, waiting = 9), older) }

    private val describingAgain = describing.copy(again = 4_532)

    @Test fun describing_again() = capture("describing_again") { Captioner(describingAgain) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun describing_again_german() = capture("describing_again_german", dark = true) { Captioner(describingAgain) }

    @Test fun ready() = capture("ready") { Captioner(ImageCaptionsStatus("ready", described = 5_787, images = 5_787, model = "studio/vision")) }

    private val someFailed = ImageCaptionsStatus(
        "ready", described = 5_770, images = 5_787, model = "northstar/vision-2", recipient = "api.northstar.example", failed = 17, retriesFailed = true,
    )

    @Test fun ready_failed() = capture("ready_failed") { Captioner(someFailed, older) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun ready_failed_german() = capture("ready_failed_german", dark = true) { Captioner(someFailed.copy(describeExisting = false), emptyList()) }

    @Test fun off() = capture("off") { Captioner(ImageCaptionsStatus("off", images = 5_787)) }

    private val unavailable = ImageCaptionsStatus("unavailable", described = 40, images = 52, reason = "The model server does not answer.")

    @Test fun unavailable() = capture("unavailable") { Captioner(unavailable) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun unavailable_german() = capture("unavailable_german", dark = true) { Captioner(unavailable) }

    private val from = listOf("WhatsApp", "Gmail", "Google Drive")

    @Test fun confirm() = capture("confirm") { DescribeImagesDialog("Vision 2", "api.northstar.example", 5_787, true, {}, {}, from) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun confirm_german() = capture("confirm_german", dark = true) { DescribeImagesDialog("Vision 2", "api.northstar.example", 5_787, true, {}, {}, from) }

    @Test fun confirm_local() = capture("confirm_local") { DescribeImagesDialog("Vision 2", null, 12, true, {}, {}) }

    @Test fun again() = capture("again") { DescribeAgainDialog({}, {}) }

    // --- Older pictures ---

    private val older = listOf(
        OlderPictures("gmail:maya.reeves@example.org", narrow = true, state = "offered", note = ResyncContentNote.MAY_MISS_INLINE),
        OlderPictures("whatsapp:local", narrow = true, state = "offered", note = ResyncContentNote.MAY_MISS_EXPIRED),
        OlderPictures("notion:studio", narrow = false, state = "offered", note = ResyncContentNote.WHOLE_SOURCE),
    )
    private val underWay = listOf(
        OlderPictures("gmail:maya.reeves@example.org", narrow = true, state = "running", seen = 3_210, added = 148),
        OlderPictures("whatsapp:local", narrow = true, state = "waiting", paused = true),
        OlderPictures("notion:studio", narrow = false, state = "running", seen = 412, added = 57),
        OlderPictures("google-drive:studio", narrow = true, state = "failed", seen = 90, added = 4, reason = "studio-desktop is offline."),
    )

    private val ended = listOf(
        OlderPictures("gmail:maya.reeves@example.org", narrow = true, state = "done", seen = 3_210, added = 1_204, failed = 6, gone = 2, note = ResyncContentNote.MAY_MISS_INLINE),
        OlderPictures("whatsapp:local", narrow = true, state = "done", seen = 90, added = 87, failed = 3, gone = 3),
        OlderPictures("notion:studio", narrow = false, state = "done", seen = 412, added = 57, failed = 1),
    )

    @Composable
    private fun Embedder(older: List<OlderPictures>, error: PictureModelsUi.OlderError? = null, captions: ImageCaptionsStatus? = null) = ModelPickerContent(
        cap = embedder, overview = overview, currentlyConfigured = true,
        imageSearch = ImageSearchStatus("ready", "vision/embed-1", images = 5_787, embedded = 5_787, bytes = 354_000_000),
        pictures = PictureModelsUi(captions = captions, older = older, olderError = error), pictureActions = PictureModelActions(catalog),
    )

    @Test fun older_offered() = capture("older_offered") { Embedder(older) }

    @Test fun older_under_way() = capture("older_under_way", dark = true) { Embedder(underWay) }

    @Test fun older_offered_dark() = capture("older_offered_dark", dark = true) { Embedder(older) }

    private val inTheCloud = listOf(OlderPictures("google-drive:studio", narrow = true, state = "offered", note = ResyncContentNote.MAY_MISS_CLOUD_ONLY))

    @Test fun older_sent() = capture("older_sent") { Embedder(inTheCloud, captions = describing) }

    @Test fun older_sent_dark() = capture("older_sent_dark", dark = true) { Embedder(inTheCloud, captions = describing) }

    @Test fun older_whole_asks() = capture("older_whole_asks") {
        Confirm(stringResource(R.string.older_whole_title, catalog.fullLabel("notion:studio")), stringResource(R.string.older_whole_body), stringResource(R.string.older_whole_confirm), danger = false, onDismiss = {}) {}
    }

    @Test fun older_no_model() = capture("older_no_model") {
        ModelPickerContent(embedder, overview, currentlyConfigured = false, pictures = PictureModelsUi(older = older), pictureActions = PictureModelActions(catalog))
    }

    @Test fun older_none() = capture("older_none") { Embedder(emptyList()) }

    @Test fun older_ended() = capture("older_ended") { Embedder(ended) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun older_ended_german() = capture("older_ended_german", dark = true) { Embedder(ended.take(1) + underWay.drop(1)) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun older_german() = capture("older_german") { Embedder(older + underWay.last(), error = PictureModelsUi.OlderError("whatsapp:local", "studio-desktop ist offline.")) }

    // --- The page of the image search model ---

    private val copies = listOf(
        PictureCopies("whatsapp:local", images = 3_104, bytes = 201_000_000),
        PictureCopies("gmail:maya.reeves@example.org", images = 2_683, bytes = 153_000_000),
    )

    private val searching = ImageSearchStatus("ready", "vision/embed-1", images = 5_787, embedded = 5_787, bytes = 354_000_000)

    @Composable
    private fun SearchPage(status: ImageSearchStatus = searching, outcome: PictureModelsUi.CopiesOutcome? = null) = ModelPickerContent(
        cap = embedder, overview = overview, currentlyConfigured = status.state != "off", imageSearch = status,
        pictures = PictureModelsUi(copies = copies, deletesCopies = true, copiesOutcome = outcome), pictureActions = PictureModelActions(catalog),
    )

    @Test fun search_copies() = capture("search_copies") { SearchPage() }

    @Test fun search_reading_again_dark() = capture("search_reading_again_dark", dark = true) {
        SearchPage(searching.copy(state = "indexing", embedded = 412), PictureModelsUi.CopiesOutcome.ReadingAgain)
    }

    @Test fun search_steps() = capture("search_steps") { SearchPage(ImageSearchStatus("off", images = 5_787, bytes = 354_000_000)) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun search_steps_german() = capture("search_steps_german", dark = true) {
        SearchPage(ImageSearchStatus("off", images = 5_787, bytes = 354_000_000), PictureModelsUi.CopiesOutcome.Deleted(12))
    }

    // --- Resync ---

    @Composable
    private fun Resync(content: ResyncContent?, pictures: ResyncContentOffer = ResyncContentOffer("pictures")) = ResyncSheetBody(
        "Notion", ResyncOffer.Choice(ResyncMode.entries), brainNote = false, onConfirm = {}, onCancel = {},
        contents = mapOf(
            ResyncContent.PICTURES to pictures,
            ResyncContent.PDFS to ResyncContentOffer("pdfs", narrow = true, note = ResyncContentNote.MAY_MISS_EXPIRED),
        ), initialContent = content,
    )

    @Test fun resync_everything() = capture("resync_everything") { Resync(null) }

    @Test fun resync_inline() = capture("resync_inline") {
        Resync(ResyncContent.PICTURES, ResyncContentOffer("pictures", narrow = true, note = ResyncContentNote.MAY_MISS_INLINE))
    }

    @Test fun resync_pictures() = capture("resync_pictures", dark = true) { Resync(ResyncContent.PICTURES) }

    @Test
    @Config(qualifiers = "de-w411dp-h1400dp-xxhdpi")
    fun resync_pictures_german() = capture("resync_pictures_german") { Resync(ResyncContent.PICTURES) }
}
