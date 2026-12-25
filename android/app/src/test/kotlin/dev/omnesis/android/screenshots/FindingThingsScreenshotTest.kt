// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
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
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.ConversationMatch
import dev.omnesis.android.transport.dto.ConversationSummary
import dev.omnesis.android.transport.dto.DocumentDate
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.DocumentPeople
import dev.omnesis.android.transport.dto.DocumentPerson
import dev.omnesis.android.transport.dto.IndexerReadiness
import dev.omnesis.android.transport.dto.NoteEntryDto
import dev.omnesis.android.transport.dto.NoteLoopDto
import dev.omnesis.android.transport.dto.NoteMomentDto
import dev.omnesis.android.transport.dto.NotesProvenanceDto
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.agent.ConversationSearchState
import dev.omnesis.android.ui.document.DocumentDetailViewModel.DocumentBundle
import dev.omnesis.android.ui.document.InspectorContent
import dev.omnesis.android.ui.document.InspectorTab
import dev.omnesis.android.ui.home.MainMenuDrawer
import dev.omnesis.android.ui.notes.NoteDayReferences
import dev.omnesis.android.ui.notes.NotesHistoryContent
import dev.omnesis.android.ui.notes.NotesHistoryState
import dev.omnesis.android.ui.search.IndexerNotice
import dev.omnesis.android.ui.search.IndexerReadinessCard
import dev.omnesis.android.ui.search.SearchAnchors
import dev.omnesis.android.ui.search.SearchContent
import dev.omnesis.android.ui.search.SearchGuideState
import dev.omnesis.android.ui.search.SearchHelp
import dev.omnesis.android.ui.search.SearchSourceChip
import dev.omnesis.android.ui.search.SearchViewModel
import java.util.TimeZone
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Finding things: narrowing a search, reading its syntax, a document's facts, past conversations and notes by day. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class FindingThingsScreenshotTest {
    private lateinit var originalZone: TimeZone
    @Before fun pinTimeZone() { originalZone = TimeZone.getDefault(); TimeZone.setDefault(TimeZone.getTimeZone("UTC")) }
    @After fun restoreTimeZone() { TimeZone.setDefault(originalZone) }

    private fun capture(name: String, content: @Composable () -> Unit) {
        for (dark in listOf(false, true)) {
            captureRoboImage(filePath = "src/test/roborazzi/finding_${name}_${if (dark) "dark" else "light"}.png") {
                CompositionLocalProvider(LocalInspectionMode provides true) {
                    OmnesisTheme(darkTheme = dark) { content() }
                }
            }
        }
    }

    private val chips = listOf(
        SearchSourceChip("gmail", "Gmail", "gmail:maya@example.com", 412),
        SearchSourceChip("notes", "Notes", "notes:local", 80),
        SearchSourceChip("files", "Files", "files:local", 61),
        SearchSourceChip("calendar", "Calendar", "calendar:local", 9),
    )
    private val anchors = SearchAnchors(
        personName = "Maya Reeves", personEmail = "maya.reeves@example.com",
        sourceId = "gmail:maya@example.com", sourceLabel = "Gmail", providerId = "google", providerName = "Google",
    )

    // Older than 30 days, so the row shows an absolute date that does not move with the clock.
    private fun result(id: String, source: String, type: String, title: String) = SearchResultItem(
        documentId = id, sourceId = source, documentType = type, title = title,
        sourceCreatedAt = "2026-03-04T07:00:00Z", chunkText = "Projected spend is tracking under plan for the quarter.", score = 0.9,
    )

    private fun people(names: List<String>, total: Int) =
        DocumentPeople(names.map { DocumentPerson(it, it, isSelf = it == "Maya Reeves") }, total)
    private val people = mapOf(
        "1" to people(listOf("Maya Reeves", "Jamie Lopez", "David Lin", "Sarah Mendez"), 7),
        "3" to people(listOf("Maya Reeves", "Jamie Lopez"), 2),
    )

    @Composable
    private fun Search(state: SearchViewModel.State, indexer: IndexerReadiness? = null) = SearchContent(
        state = state, connection = ConnectionState.Connected("d1", "Studio Northstar", listOf("read")),
        onOpenMenu = {}, onQueryChange = {}, onSearch = {}, onOpenDocument = {}, catalog = SourceCatalog(),
        guide = SearchGuideState(indexer, chips, anchors, people),
    )

    @Test
    fun search_start() = capture("search_start") { Search(SearchViewModel.State()) }

    @Test
    fun search_results_with_filters() = capture("search_results") {
        Search(
            SearchViewModel.State(
                query = "budget source:gmail source:notes", lastQuery = "budget source:gmail source:notes", hasSearched = true,
                status = SearchViewModel.Status.Results(
                    listOf(
                        result("1", "gmail:maya@example.com", "email", "Re: Q4 budget review"),
                        result("2", "notes:local", "note", "Budget questions"),
                        result("3", "gmail:maya@example.com", "email", "Budget sign-off"),
                    ),
                    42.0,
                ),
            ),
            IndexerReadiness(status = "loading-model", progress = 0.42, stage = "loading-model"),
        )
    }

    @Test
    @Config(qualifiers = "w411dp-h1700dp-xxhdpi")
    fun search_syntax() = capture("search_syntax") {
        Column(Modifier.background(OmTheme.colors.bgPrimary)) { SearchHelp(anchors, {}, startExpanded = true) }
    }

    @Test
    fun search_syntax_without_anchors() = capture("search_syntax_plain") {
        Column(Modifier.background(OmTheme.colors.bgPrimary)) { SearchHelp(SearchAnchors(), {}, startExpanded = true) }
    }

    @Test
    fun indexer_states() = capture("indexer_states") {
        Column(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)) {
            IndexerReadinessCard(IndexerNotice.Warming(42, "warmup", "Checking the index")) {}
            IndexerReadinessCard(IndexerNotice.Warming(42, "warmup", "Checking the index"), startExpanded = true) {}
            IndexerReadinessCard(IndexerNotice.Failed("worker exited with code 1"), startExpanded = true) {}
            IndexerReadinessCard(IndexerNotice.NeedsModel(true, "Embedding model not found"), startExpanded = true) {}
            IndexerReadinessCard(IndexerNotice.Disabled("Turned off")) {}
        }
    }

    @Test
    @Config(qualifiers = "w411dp-h1300dp-xxhdpi")
    fun document_facts() = capture("document_facts") {
        Column(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)) {
            InspectorContent(
                bundle = DocumentBundle(
                    doc = DocumentDetail(
                        id = "doc-7f3a91", providerId = "notes:local", sourceId = "notes:local", externalId = "note-42",
                        title = "Rehearsal checklist", content = "Book the room before September.",
                        metadata = buildJsonObject { put("documentType", "note"); put("relevanceScore", 0.87) },
                        sourceCreatedAt = "2026-04-12T10:14:00Z", streamId = "device-1", deviceName = "Studio laptop",
                    ),
                    people = emptyList(),
                    attachments = emptyList(),
                    dates = listOf(
                        DocumentDate("date", resolvedStart = "2026-08-04", text = "4 August"),
                        DocumentDate("range", "2026-08", "2026-09", text = "August to September"),
                        DocumentDate("range", resolvedEnd = "2026-09", mod = "before", text = "before September"),
                    ),
                ),
                onDone = {},
                initialTab = InspectorTab.Metadata,
            )
        }
    }

    private val conversations = listOf(
        ConversationSummary("s1", "Garden plan", messageCount = 6, match = ConversationMatch("…plant the tomatoes in May, once the frost is over…")),
        ConversationSummary("s2", "Tomato soup for eight", messageCount = 2),
    )

    @Composable
    private fun Drawer(search: ConversationSearchState) = MainMenuDrawer(
        currentRoute = "agent", conversations = conversations, conversationsLoading = false, conversationSearch = search,
        onNewConversation = {}, onNavigate = {}, onResumeConversation = {}, onDeleteConversation = {}, onOpenSettings = {},
    )

    @Test
    fun conversations_found() = capture("conversations_found") { Drawer(ConversationSearchState("tomatoes", results = conversations)) }

    @Test
    fun conversations_none() = capture("conversations_none") { Drawer(ConversationSearchState("telescope")) }

    @Test
    fun conversations_failed() = capture("conversations_failed") {
        Drawer(ConversationSearchState("telescope", error = "Couldn't connect to the gateway."))
    }

    private val dayReferences = NotesProvenanceDto(
        documentId = "doc-13",
        mentions = listOf(
            NoteMomentDto("m1", "Design workshop", "event", "2026-07-19T12:00:00Z"),
            NoteMomentDto("m2", "Send the marathon entry form before the early price ends", "deadline", "2026-07-20T12:00:00Z"),
        ),
        loops = listOf(NoteLoopDto("l1", "Reserve a room", "open")),
    )

    @Test
    fun note_day_references() = capture("note_day_references") {
        Column(Modifier.background(OmTheme.colors.bgPrimary).padding(16.dp)) {
            NoteDayReferences("2026-07-13", dayReferences, showsBrain = true, refresh = {}, startOpen = true)
        }
    }

    @Test
    fun notes_by_day() = capture("notes_by_day") {
        fun note(id: String, day: String, text: String) = NoteEntryDto(id, day, "${day}T10:00:00Z", "${day}T10:00:00Z", text)
        NotesHistoryContent(
            NotesHistoryState(
                entries = listOf(
                    note("1", "2026-07-13", "Water the balcony plants on Saturday."),
                    note("2", "2026-07-13", "The spare projector cable is in the studio cupboard."),
                    note("3", "2026-07-12", "Ask about the kitchen tap."),
                ),
                loading = false, cursor = "next", references = mapOf("2026-07-13" to dayReferences),
            ),
            {}, {}, {}, {}, {}, {}, {}, {}, {},
        )
    }
}
