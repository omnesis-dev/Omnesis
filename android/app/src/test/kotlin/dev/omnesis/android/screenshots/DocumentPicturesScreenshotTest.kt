// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.AgentDocRef
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.DocumentAttachment
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.RecentDocument
import dev.omnesis.android.transport.dto.RecentItemsResponse
import dev.omnesis.android.transport.dto.SearchResponse
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.transport.dto.SearchScoreBreakdown
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.agent.AgentCitation
import dev.omnesis.android.ui.agent.AgentCitationEntry
import dev.omnesis.android.ui.agent.CitationsDrawer
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.document.DocumentDetailContent
import dev.omnesis.android.ui.document.DocumentDetailViewModel.DocumentBundle
import dev.omnesis.android.ui.document.DocumentDetailViewModel.SourceDisplay
import dev.omnesis.android.ui.document.DocumentDetailViewModel.SourceDisplayLookup
import dev.omnesis.android.ui.document.DocumentPictureViewer
import dev.omnesis.android.ui.document.LocalDocumentPictures
import dev.omnesis.android.ui.models.ModelPickerContent
import dev.omnesis.android.ui.models.ModelsContent
import dev.omnesis.android.ui.models.RemoteImageModelDialog
import dev.omnesis.android.ui.models.sampleModelsOverview
import dev.omnesis.android.ui.search.SearchContent
import dev.omnesis.android.ui.search.SearchViewModel
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.sources.SourceRecentContent
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Every view that shows a document's small picture, and the model behind finding things by it. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DocumentPicturesScreenshotTest {
    private val connection = ConnectionState.Connected("d1", "Studio Northstar", listOf("read", "admin"))
    private val catalog = SourceCatalog()

    private fun capture(name: String, dark: Boolean, cited: Map<String, DrawnPicture> = emptyMap(), content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/pictures_$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true, LocalDocumentPictures provides DrawnPictures(cited)) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    // --- Search ---

    private fun hit(id: String, source: String, type: String, title: String, text: String, picture: DocumentPreview?, imageMatch: Boolean = false) =
        SearchResultItem(
            documentId = id, sourceId = source, documentType = type, title = title, sourceCreatedAt = "2026-03-04T07:00:00Z",
            chunkText = text, score = 0.8, preview = picture, imageMatch = imageMatch,
        )

    private val results = listOf(
        hit("p1", "photos:local", "photo", "Photo, 4 March 2026", "", DrawnPicture.BICYCLE.preview, imageMatch = true)
            .copy(scoreBreakdown = SearchScoreBreakdown(imageRank = 1, rrfScore = 0.0164, finalScore = 0.81)),
        hit("p2", "photos:local", "photo", "Photo, 2 March 2026", "STELLAR SOUND Cable 5m 18.00 Mic stand 46.50 Strings 12.90 TOTAL 86.80", DrawnPicture.RECEIPT.preview),
        hit("p3", "files:local", "file", "studio-northstar-invoice-0042-room-hire-and-catering.pdf", "Room hire, two days. Projector. Catering for eight.", DrawnPicture.INVOICE.preview, imageMatch = true),
        hit("p4", "gmail:maya@example.com", "email", "Bicycle for the trip", "I can lend you mine for the weekend, it is by the wall at the back.", null),
        hit("p5", "photos:local", "photo", "Photo, 28 February 2026", "The picture of this one could not be loaded.", DocumentPreview("/documents/gone/preview", width = 4, height = 3)),
    )

    @Composable
    private fun Search(imagesOnly: Boolean = false, results: List<SearchResultItem> = this.results) = SearchContent(
        state = SearchViewModel.State(
            query = "bicycle against a wall", lastQuery = "bicycle against a wall", hasSearched = true,
            status = SearchViewModel.Status.Results(results, 143.0, SearchResponse(results = results, imageMatches = 6)),
            imagesOnly = imagesOnly,
        ),
        connection = connection, onOpenMenu = {}, onQueryChange = {}, onSearch = {}, onOpenDocument = {}, catalog = catalog, onClear = {},
    )

    @Test fun search_light() = capture("search_light", dark = false) { Search() }

    @Test fun search_dark() = capture("search_dark", dark = true) { Search() }

    @Test
    @Config(qualifiers = "fr-w411dp-h891dp-xxhdpi")
    fun search_french() = capture("search_french", dark = false) { Search() }

    @Test fun search_only_pictures() = capture("search_only_pictures", dark = false) {
        Search(imagesOnly = true, results = results.filter { it.imageMatch })
    }

    @Test
    @Config(sdk = [34], fontScale = 1.5f)
    fun search_large_text() = capture("search_large_text", dark = false) { Search() }

    // --- A document's own page ---

    private fun detail(title: String, text: String, type: String, picture: DocumentPreview?, attachments: List<DocumentAttachment> = emptyList()) =
        DocumentBundle(
            doc = DocumentDetail(
                id = "doc-1", providerId = "photos", sourceId = "photos:local", externalId = "41", title = title, content = text,
                metadata = buildJsonObject { put("documentType", type) }, sourceCreatedAt = "2026-03-04T07:00:00Z", preview = picture,
            ),
            people = emptyList(),
            attachments = attachments,
            sourceDisplay = SourceDisplayLookup(mapOf("photos:local" to SourceDisplay("Photos", SourceIconModel(fallbackInitial = "P")))),
        )

    @Composable
    private fun Detail(bundle: DocumentBundle) = DocumentDetailContent(state = Loadable.Content(bundle), onBack = {}, onRetry = {})

    private val photo = detail("Photo, 4 March 2026", "Harbour, boats, sunset", "photo", DrawnPicture.HARBOUR.preview)

    @Test fun document_light() = capture("document_light", dark = false) { Detail(photo) }

    @Test fun document_dark() = capture("document_dark", dark = true) { Detail(photo) }

    @Test fun document_tall() = capture("document_tall", dark = false) {
        Detail(detail("Photo, 2 March 2026", "STELLAR SOUND\nCable 5m 18.00\nTOTAL 86.80", "photo", DrawnPicture.RECEIPT.preview))
    }

    private fun attachment(id: String, title: String, picture: DocumentPreview?, mimeType: String? = null) =
        DocumentAttachment(id = id, externalId = id, title = title, attachmentId = id, mimeType = mimeType, preview = picture)

    @Test fun conversation_attachments() = capture("conversation_attachments", dark = true) {
        Detail(
            detail(
                "Workshop planning", "Maya Reeves: here is the board from this morning.\n\nJamie Lopez: and the receipt for the cables.", "conversation", null,
                listOf(
                    attachment("a1", "board.jpg", DrawnPicture.WHITEBOARD.preview),
                    attachment("a2", "receipt.jpg", DrawnPicture.RECEIPT.preview),
                    attachment("a3", "agenda.docx", null),
                    attachment("a4", "studio-northstar-invoice-0042.pdf", DrawnPicture.INVOICE.preview),
                    attachment("a5", "harbour.jpg", DrawnPicture.HARBOUR.preview),
                ),
            ),
        )
    }

    @Test fun viewer() = capture("viewer", dark = true) { DocumentPictureViewer(DrawnPicture.HARBOUR.preview, "Harbour", onClose = {}) }

    // --- Recent documents ---

    @Test fun recent_light() = capture("recent_light", dark = false) {
        val docs = listOf(
            RecentDocument("r1", "photos:local", title = "Photo, 4 March 2026", documentType = "photo", sourceCreatedAt = "2026-03-04T07:00:00Z", preview = DrawnPicture.HARBOUR.preview),
            RecentDocument("r2", "photos:local", title = "Photo, 2 March 2026", contentPreview = "Kickoff plan. Design, build, launch.", documentType = "photo", sourceCreatedAt = "2026-03-02T07:00:00Z", preview = DrawnPicture.WHITEBOARD.preview),
            RecentDocument("r3", "photos:local", title = "Photo, 1 March 2026", contentPreview = "No small copy was kept of this one.", documentType = "photo", sourceCreatedAt = "2026-03-01T07:00:00Z"),
        )
        SourceRecentContent("Photos", Loadable.Content(RecentItemsResponse.Documents(docs)), onBack = {}, onRetry = {}, onOpenDocument = {})
    }

    private fun conversation(
        id: String,
        title: String,
        text: String,
        time: String,
        attachments: List<DocumentAttachment> = emptyList(),
        count: Int = attachments.size,
    ) = RecentDocument(
        id, "chat:local", title = title, contentPreview = text, documentType = "conversation",
        sourceCreatedAt = time, latestAt = time, attachments = attachments, attachmentCount = count,
    )

    @Composable
    private fun RecentConversations() = SourceRecentContent(
        "Chat",
        Loadable.Content(
            RecentItemsResponse.Documents(
                listOf(
                    conversation(
                        "c1", "Trail crew", "Maya Reeves: The ridge path is clear again, photos attached.", "2026-03-04T09:00:00Z",
                        listOf(
                            attachment("c1a", "harbour-morning.jpg", DrawnPicture.HARBOUR.preview),
                            attachment("c1b", "bicycle-by-the-wall.jpg", DrawnPicture.BICYCLE.preview),
                            attachment("c1c", "Saturday-plan.pdf", null, "application/pdf"),
                        ),
                    ),
                    conversation(
                        "c2", "Harvest supper", "Jamie Lopez: Here is everything from last night.", "2026-03-04T07:00:00Z",
                        listOf(
                            attachment("c2a", "receipt.jpg", DrawnPicture.RECEIPT.preview),
                            attachment("c2b", "voice-note.m4a", null, "audio/mp4"),
                        ),
                        count = 30,
                    ),
                    conversation("c3", "David Lin", "Me: See you at the studio at ten.", "2026-03-03T18:00:00Z"),
                    conversation(
                        "c4", "Sarah Mendez", "Sarah Mendez: The signed agreement, for your files.", "2026-03-02T10:00:00Z",
                        listOf(attachment("c4a", "rental-agreement.pdf", DrawnPicture.INVOICE.preview, "application/pdf")),
                    ),
                ),
            ),
        ),
        onBack = {}, onRetry = {}, onOpenDocument = {},
    )

    @Test fun recent_conversations_light() = capture("recent_conversations_light", dark = false) { RecentConversations() }

    @Test fun recent_conversations_dark() = capture("recent_conversations_dark", dark = true) { RecentConversations() }

    @Test
    @Config(sdk = [34], fontScale = 1.5f)
    fun recent_conversations_large_text() = capture("recent_conversations_large_text", dark = false) { RecentConversations() }

    // --- Sources of an answer ---

    private val cited = mapOf("s1" to DrawnPicture.WHITEBOARD, "s3" to DrawnPicture.INVOICE)

    private fun citations() = listOf(
        AgentCitation(
            "s1", AgentDocRef(documentId = "s1", sourceId = "photos:local", title = "Photo, 4 March 2026"),
            docNote = "The board from the kickoff, with the three steps.",
        ),
        AgentCitation(
            "s2", AgentDocRef(documentId = "s2", sourceId = "whatsapp:demo", title = "Workshop planning"),
            entries = listOf(AgentCitationEntry("t1", "m1", "Thursday works. I'll bring the slides.", null, "Jamie Lopez")),
        ),
        AgentCitation("s3", AgentDocRef(documentId = "s3", sourceId = "google-drive:demo", title = "studio-northstar-invoice-0042.pdf")),
    )

    @Composable
    private fun Sources() = Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)) {
        CitationsDrawer(open = true, citations = citations(), catalog = catalog, onClose = {}, onOpenDocument = {}, progressOverride = 1f)
    }

    @Test fun sources_light() = capture("sources_light", dark = false, cited) { Sources() }

    @Test fun sources_dark() = capture("sources_dark", dark = true, cited) { Sources() }

    // --- The model ---

    private val capability = CapabilityMeta(
        role = "image-embedder", title = "Image search", description = "Finds photos and picture attachments by what they show.", icon = "image", section = "core",
    )

    private val overview = sampleModelsOverview().let { it.copy(capabilities = it.capabilities + capability) }

    @Composable
    private fun Picker(status: ImageSearchStatus) = Column(Modifier.background(OmTheme.colors.bgPrimary)) {
        ModelPickerContent(cap = capability, overview = overview, currentlyConfigured = status.model != null, imageSearch = status)
    }

    private val indexing = ImageSearchStatus("indexing", "vision/embed-1", images = 5_787, embedded = 1_240, bytes = 354_000_000)

    @Test fun model_indexing() = capture("model_indexing", dark = false) { Picker(indexing) }

    @Test fun model_indexing_remote_dark() = capture("model_indexing_remote_dark", dark = true) {
        Picker(indexing.copy(remote = true, recipient = "api.northstar.example", failed = 3, servingPrevious = true))
    }

    @Test fun model_unavailable() = capture("model_unavailable", dark = false) {
        Picker(ImageSearchStatus("unavailable", "vision/embed-1", images = 40, bytes = 2_400_000, reason = "The model server does not answer."))
    }

    @Test fun model_none_with_copies() = capture("model_none_with_copies", dark = false) {
        Picker(ImageSearchStatus("off", images = 1_204, bytes = 78_300_000))
    }

    @Test fun model_none_without_copies() = capture("model_none_without_copies", dark = true) { Picker(ImageSearchStatus("off")) }

    @Composable
    private fun SearchModelQuestion() = Confirm(
        stringResource(R.string.models_search_confirm_title, "Example Embed 3"), stringResource(R.string.models_search_confirm_body),
        stringResource(R.string.models_search_confirm_action), danger = false, onDismiss = {},
    ) {}

    @Test fun model_search_confirm() = capture("model_search_confirm", dark = false) { SearchModelQuestion() }

    @Test fun model_search_confirm_dark() = capture("model_search_confirm_dark", dark = true) { SearchModelQuestion() }

    @Test fun model_remote_confirm() = capture("model_remote_confirm", dark = false) {
        RemoteImageModelDialog("api.northstar.example", onConfirm = {}, onDismiss = {})
    }

    @Test
    @Config(qualifiers = "de-w411dp-h891dp-xxhdpi")
    fun model_remote_confirm_german() = capture("model_remote_confirm_german", dark = true) {
        RemoteImageModelDialog("api.northstar.example", onConfirm = {}, onDismiss = {})
    }

    @Test fun models_page() = capture("models_page", dark = false) {
        ModelsContent(Loadable.Content(overview), connection, onBack = {}, onRetry = {}, imageSearch = indexing)
    }
}
