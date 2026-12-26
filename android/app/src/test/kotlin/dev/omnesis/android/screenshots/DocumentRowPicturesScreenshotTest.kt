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
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.AgentDocRef
import dev.omnesis.android.transport.dto.AgentToolResult
import dev.omnesis.android.transport.dto.AnswerCitation
import dev.omnesis.android.transport.dto.DailyBriefSourceDto
import dev.omnesis.android.transport.dto.DocumentCaption
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.DocumentNearDupes
import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.dto.DocumentRefs
import dev.omnesis.android.transport.dto.DocumentSummary
import dev.omnesis.android.transport.dto.InboundRef
import dev.omnesis.android.transport.dto.NearDupEdge
import dev.omnesis.android.transport.dto.OutboundRef
import dev.omnesis.android.transport.dto.SearchGraphDocument
import dev.omnesis.android.transport.dto.SearchProvenance
import dev.omnesis.android.transport.dto.SearchResponse
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.transport.dto.TaskDocumentDto
import dev.omnesis.android.transport.dto.TaskDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.agent.AgentBatchEphemeralCards
import dev.omnesis.android.ui.agent.AgentCitation
import dev.omnesis.android.ui.agent.AgentContent
import dev.omnesis.android.ui.agent.AgentCoordinator
import dev.omnesis.android.ui.agent.AgentToolCall
import dev.omnesis.android.ui.agent.AgentToolChild
import dev.omnesis.android.ui.agent.AgentTurnBuilder
import dev.omnesis.android.ui.agent.CitationsDrawer
import dev.omnesis.android.ui.agent.DailyBriefContext
import dev.omnesis.android.ui.agent.DailyBriefFixtures
import dev.omnesis.android.ui.agent.LocalAgentTimersFrozen
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.document.DocumentDetailContent
import dev.omnesis.android.ui.document.DocumentDetailViewModel.DocumentBundle
import dev.omnesis.android.ui.document.DocumentPictures
import dev.omnesis.android.ui.document.InspectorContent
import dev.omnesis.android.ui.document.InspectorTab
import dev.omnesis.android.ui.document.LocalDocumentPictures
import dev.omnesis.android.ui.privacy.AuditToolCard
import dev.omnesis.android.ui.privacy.DirectCardContent
import dev.omnesis.android.ui.privacy.DirectCardDestination
import dev.omnesis.android.ui.privacy.DirectCardRow
import dev.omnesis.android.ui.privacy.PrivacyCitationList
import dev.omnesis.android.ui.privacy.privacyCitationRows
import dev.omnesis.android.ui.search.SearchContent
import dev.omnesis.android.ui.search.SearchViewModel
import dev.omnesis.android.ui.tasks.TaskEditorContent
import dev.omnesis.android.ui.tasks.TaskEditorDraft
import dev.omnesis.android.ui.watches.WatchDetailContent
import dev.omnesis.android.ui.watches.WatchDetailUiState
import dev.omnesis.android.ui.watches.WatchFiringContent
import dev.omnesis.android.ui.watches.WatchFiringRow
import dev.omnesis.android.ui.watches.WatchFiringUi
import java.time.LocalDate
import kotlinx.coroutines.awaitCancellation
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Rows that name a document, each beside one without a picture: the picture stands where the
 * source's icon was, and the icon stays while it loads and where there is none.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DocumentRowPicturesScreenshotTest {
    private val catalog = SourceCatalog()

    private val byId = mapOf(
        "board" to DrawnPicture.WHITEBOARD, "invoice" to DrawnPicture.INVOICE,
        "receipt" to DrawnPicture.RECEIPT, "harbour" to DrawnPicture.HARBOUR,
    )
    private val description = DocumentCaption(
        "A whiteboard with three boxes joined by arrows, labelled design, build and launch. A date is circled in the corner.",
        "studio/vision-2", "2026-03-04T08:00:00Z",
    )
    private val drawn = DrawnPictures(byId, mapOf("board" to description))

    /** Every picture is known of and none has arrived. */
    private val arriving = object : DocumentPictures {
        override suspend fun imageData(preview: DocumentPreview): ByteArray = awaitCancellation()
        override suspend fun forDocuments(ids: Collection<String>): Map<String, DocumentSummary> = drawn.forDocuments(ids)
    }

    private fun capture(
        name: String,
        dark: Boolean = false,
        pictures: DocumentPictures? = drawn,
        content: @Composable () -> Unit,
    ) {
        captureRoboImage(filePath = "src/test/roborazzi/row_pictures_$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides (pictures !== arriving), LocalDocumentPictures provides pictures) {
                OmnesisTheme(darkTheme = dark) {
                    Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)) { content() }
                }
            }
        }
    }

    // --- Watch firings ---

    private fun firing(seq: Int, id: String, title: String, source: String) = WatchFiringDto(
        seq = seq, firedAt = "2030-03-17T1$seq:46:40.000Z", documents = listOf(WatchFiringDocumentDto(id, title, source)),
    )

    private val watch = WatchPage(id = "w_invoice", name = "invoice-due", status = "active", label = "Invoice due", request = "Tell me when an invoice arrives")

    @Composable
    private fun Firings() = WatchDetailContent(
        state = WatchDetailUiState(
            loading = false,
            watch = WatchRecordDto(id = "w_invoice", name = "invoice-due", status = "active", label = "Invoice due", request = watch.request, firings = 4),
            page = watch,
            firings = listOf(
                firing(4, "invoice", "studio-northstar-invoice-0042.pdf", "files:local"),
                firing(3, "receipt", "Stellar Sound, two sessions", "photos:local"),
                firing(2, "mail", "Workshop deposit", "gmail:maya@example.com"),
                WatchFiringDto(seq = 1, firedAt = "2030-03-17T11:46:40.000Z"),
            ),
        ),
        onRetry = {},
        catalog = catalog,
    )

    @Test fun firings() = capture("firings") { Firings() }

    @Test fun firings_dark() = capture("firings_dark", dark = true) { Firings() }

    @Test fun firings_loading() = capture("firings_loading", pictures = arriving) { Firings() }

    @Test fun firings_without_pictures() = capture("firings_none", pictures = null) { Firings() }

    @Test fun firing() = capture("firing") {
        val matched = WatchFiringDto(
            seq = 41, firedAt = "2030-03-17T17:46:40.000Z",
            documents = listOf(WatchFiringDocumentDto("invoice", "studio-northstar-invoice-0042.pdf", "files:local")),
            items = listOf(WatchFiringItem("m1", "invoice", author = "Maya Reeves", excerpt = "Here is the invoice for the March session.")),
        )
        WatchFiringContent(WatchFiringRow(matched, null), watch, WatchFiringUi("seq:41"), catalog)
    }

    // --- What a document is linked to ---

    private val document = DocumentDetail(
        id = "board", providerId = "files", sourceId = "files:local", externalId = "7", title = "board.jpg", content = "Design. Build. Launch.",
        metadata = buildJsonObject { put("documentType", "image") }, sourceCreatedAt = "2026-03-04T07:00:00Z",
        preview = DrawnPicture.WHITEBOARD.preview, caption = description,
    )

    @Composable
    private fun Links() = InspectorContent(
        bundle = DocumentBundle(
            doc = document, people = emptyList(), attachments = emptyList(),
            refs = DocumentRefs(
                outbound = listOf(
                    OutboundRef(linkType = "attachment", targetDocId = "invoice", targetTitle = "studio-northstar-invoice-0042.pdf", targetSourceId = "files:local", preview = DrawnPicture.INVOICE.preview),
                    OutboundRef(linkType = "intra-source", targetDocId = "notes", targetTitle = "Kickoff notes", targetSourceId = "notes:local"),
                ),
                inbound = listOf(
                    InboundRef(sourceDocId = "chat", sourceTitle = "Workshop planning", sourceSourceId = "whatsapp:demo", linkType = "attachment"),
                ),
            ),
            nearDupes = DocumentNearDupes(
                edges = listOf(NearDupEdge(otherDocId = "board-2", otherTitle = "board (1).jpg", otherSourceId = "files:local", jaccard = 0.98, preview = DrawnPicture.WHITEBOARD.preview)),
            ),
        ),
        onDone = {}, initialTab = InspectorTab.Graph,
    )

    @Test fun links() = capture("links") { Links() }

    @Test fun links_dark() = capture("links_dark", dark = true) { Links() }

    // --- Tasks ---

    @Test fun task_documents() = capture("task_documents") {
        val task = TaskDto(
            id = "t1", title = "Pay Studio Northstar", accepted = true,
            documents = listOf(
                TaskDocumentDto("invoice", "studio-northstar-invoice-0042.pdf", "files:local"),
                TaskDocumentDto("mail", "Re: room hire", "gmail:maya@example.com"),
                TaskDocumentDto("receipt", "Photo, 2 March 2026", "photos:local"),
            ),
        )
        TaskEditorContent(TaskEditorDraft.from(task, LocalDate.of(2026, 3, 4)), onCancel = {}, onSave = {}, onHistory = {}, documents = task.documents)
    }

    // --- Search connections ---

    @Test fun search_connections() = capture("search_connections") {
        val file = "files:local"
        val related = SearchProvenance(
            copies = listOf(
                SearchGraphDocument("invoice", file, "studio-northstar-invoice-0042.pdf"),
                SearchGraphDocument("board", file, "board.jpg"),
                SearchGraphDocument("mail", "gmail:maya@example.com", "Re: room hire"),
            ),
        )
        val results = listOf(
            SearchResultItem(
                "invoice", file, "file", "studio-northstar-invoice-0042.pdf", sourceCreatedAt = "2026-03-04T07:00:00Z",
                chunkText = "Room hire, two days. Projector.", score = 0.9, provenance = related, preview = DrawnPicture.INVOICE.preview,
            ),
        )
        SearchContent(
            state = SearchViewModel.State(
                query = "room hire", lastQuery = "room hire", hasSearched = true,
                status = SearchViewModel.Status.Results(results, 87.0, SearchResponse(results = results)),
            ),
            connection = ConnectionState.Connected("d1", "Studio Northstar", listOf("read")),
            onOpenMenu = {}, onQueryChange = {}, onSearch = {}, onOpenDocument = {}, catalog = catalog, onClear = {},
        )
    }

    // --- Shared answers ---

    @Test fun shared_citations() = capture("shared_citations") {
        val invoice = AnswerCitation(documentId = "invoice", sourceType = "files", title = "studio-northstar-invoice-0042.pdf", timestamp = "2026-03-04T09:30:00Z")
        val board = AnswerCitation(documentId = "board", sourceType = "files", title = "board.jpg", timestamp = "2026-03-04T09:30:00Z")
        val receipt = AnswerCitation(documentId = "receipt", sourceType = "photos", title = "Photo, 2 March 2026")
        Box(Modifier.padding(OmSpacing.lg)) {
            // The board's title was withheld and the receipt was withheld whole, so neither shows its picture.
            PrivacyCitationList(
                heading = "Sources shared",
                rows = privacyCitationRows(released = listOf(invoice, board.copy(title = null)), drafted = listOf(invoice, board, receipt)),
                catalog = catalog,
            )
        }
    }

    // --- What the assistant read, and what it wrote from it ---

    private fun ref(id: String, title: String, source: String) = AgentDocRef(documentId = id, sourceId = source, title = title)

    private val read = AgentToolResult.SearchResults(
        results = listOf(
            ref("invoice", "studio-northstar-invoice-0042.pdf", "files:local"),
            ref("mail", "Re: room hire", "gmail:maya@example.com"),
            ref("receipt", "Photo, 2 March 2026", "photos:local"),
        ),
    )

    @Composable
    private fun SearchCard() = CompositionLocalProvider(LocalAgentTimersFrozen provides true) {
        AgentBatchEphemeralCards(
            call = AgentToolCall(
                toolCallId = "s1", tool = "search_many", argsKnown = true, result = AgentToolResult.SearchBatch(),
                children = listOf(AgentToolChild(index = 0, tool = "search_documents", argsSummary = "room hire", result = read)),
            ),
            catalog = catalog, freeze = true,
        )
    }

    @Test fun assistant_search() = capture("assistant_search") { SearchCard() }

    @Test fun assistant_search_loading() = capture("assistant_search_loading", pictures = arriving) { SearchCard() }

    @Test fun audit_card() = capture("audit_card") {
        fun row(id: String, title: String, source: String) = DirectCardRow(title, destination = DirectCardDestination.Document(id, source, title))
        AuditToolCard(
            tool = "search_many",
            content = DirectCardContent(
                "Search", "room hire",
                rows = listOf(row("invoice", "studio-northstar-invoice-0042.pdf", "files:local"), row("mail", "Re: room hire", "gmail:maya@example.com")),
            ),
            rawPayload = null, timeText = "09:41", catalog = catalog,
        )
    }

    @Test fun brief() = capture("brief") {
        val (origin, messages) = DailyBriefFixtures.conversation(1)
        val references = listOf(
            DailyBriefSourceDto("invoice", "studio-northstar-invoice-0042.pdf", "files"),
            DailyBriefSourceDto("mail", "Re: room hire", "gmail"),
            DailyBriefSourceDto("board", "board.jpg", "files"),
        )
        CompositionLocalProvider(LocalAgentTimersFrozen provides true) {
            AgentContent(
                state = AgentCoordinator.UiState(
                    hasClient = true, sessionId = DailyBriefFixtures.CONVERSATION_ID, title = "Morning brief", conversationOrigin = origin,
                    chat = AgentTurnBuilder.stateFrom(messages, breakBefore = AgentTurnBuilder.briefTurnBreaks(origin, 0)),
                ),
                catalog = catalog,
                onOpenMenu = {}, onSend = { _, _ -> }, onStop = {}, onRetry = {}, onNewConversation = {}, onFlushEphemeral = {}, onOpenDocument = {},
                dailyBrief = DailyBriefContext(
                    now = { DailyBriefFixtures.now }, zone = { DailyBriefFixtures.zone },
                    preloaded = listOf(DailyBriefFixtures.today.copy(items = emptyList(), references = references)),
                ),
            )
        }
    }

    // --- The written description ---

    @Composable
    private fun Described() = DocumentDetailContent(
        state = Loadable.Content(DocumentBundle(doc = document, people = emptyList(), attachments = emptyList())), onBack = {}, onRetry = {},
    )

    @Test fun description() = capture("description") { Described() }

    @Test
    @Config(qualifiers = "de-w411dp-h891dp-xxhdpi")
    fun description_german() = capture("description_german", dark = true) { Described() }

    @Test fun description_in_sources() = capture("description_in_sources") {
        CitationsDrawer(
            open = true, catalog = catalog, onClose = {}, onOpenDocument = {}, progressOverride = 1f,
            citations = listOf(
                AgentCitation("board", AgentDocRef(documentId = "board", sourceId = "files:local", title = "board.jpg"), docNote = "The board from the kickoff."),
                AgentCitation("mail", AgentDocRef(documentId = "mail", sourceId = "gmail:maya@example.com", title = "Re: room hire")),
            ),
        )
    }
}
