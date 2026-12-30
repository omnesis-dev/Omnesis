// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DocumentContinuationPart
import dev.omnesis.android.transport.dto.DocumentContinuationView
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.DocumentItemAuthorView
import dev.omnesis.android.transport.dto.DocumentItemParentView
import dev.omnesis.android.transport.dto.PersonMention
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.document.DocumentDetailContent
import dev.omnesis.android.ui.document.DocumentDetailViewModel.DocumentBundle
import dev.omnesis.android.ui.document.DocumentDetailViewModel.SourceDisplay
import dev.omnesis.android.ui.document.DocumentDetailViewModel.SourceDisplayLookup
import dev.omnesis.android.ui.document.ItemBodyBuilder
import dev.omnesis.android.ui.document.sampleMetadata
import java.util.TimeZone
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The document screen for a body that declares items: a chat day, a notes
 * day, an assistant conversation, a call log, a reply to another day, a
 * thread over several days from a gateway that names no noun, and one part of
 * a split day. Every name, number and message is invented.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DocumentItemsScreenshotTest {
    private lateinit var originalZone: TimeZone

    @Before fun pinTimeZone() { originalZone = TimeZone.getDefault(); TimeZone.setDefault(TimeZone.getTimeZone("UTC")) }

    @After fun restoreTimeZone() { TimeZone.setDefault(originalZone) }

    private fun capture(name: String, dark: Boolean, fontScale: Float = 1f, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            val density = LocalDensity.current
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalDensity provides Density(density.density, fontScale),
            ) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    private val maya = DocumentItemAuthorView(name = "Maya Reeves", personId = "p-maya", personName = "Maya Reeves")
    private val jamie = DocumentItemAuthorView(name = "Jamie Lopez", personId = "p-jamie", personName = "Jamie Lopez")
    private val david = DocumentItemAuthorView(name = "David Lin")
    private val self = DocumentItemAuthorView(name = "You", personId = "p-self", isSelf = true)

    private fun bundle(
        sourceId: String,
        sourceName: String,
        documentType: String,
        title: String,
        externalId: String,
        body: ItemBodyBuilder,
        itemNoun: String?,
        continuation: DocumentContinuationView? = null,
        people: Int = 0,
    ) = DocumentBundle(
        doc = DocumentDetail(
            id = "doc-$externalId", providerId = sourceId, sourceId = sourceId, externalId = externalId,
            title = title, content = body.content, contentHash = "invented",
            metadata = sampleMetadata(documentType = documentType),
            // Far enough back that the header shows a date, which does not move with the day the goldens are recorded.
            sourceCreatedAt = "2026-03-14T17:40:00Z",
            items = body.items, itemNoun = itemNoun, continuation = continuation,
        ),
        itemized = body.itemize(),
        people = (1..people).map { PersonMention(personId = "p$it", canonicalName = "Person $it") },
        sourceDisplay = SourceDisplayLookup(mapOf(sourceId to SourceDisplay(sourceName, SourceIconModel(fallbackInitial = sourceName.take(1))))),
    )

    @Composable
    private fun Screen(bundle: DocumentBundle, focusItemId: String? = null) {
        check(bundle.itemized != null) { "the fixture's items do not fit its body" }
        DocumentDetailContent(state = Loadable.Content(bundle), onBack = {}, onRetry = {}, focusItemId = focusItemId)
    }

    // MARK: - A chat day: replies, an edit, a mention, a bot, a system line

    private fun chatDay() = bundle(
        sourceId = "chat:demo", sourceName = "Chat", documentType = "conversation",
        title = "Workshop planning", externalId = "workshop:2026-03-14", people = 4, itemNoun = "message",
        body = ItemBodyBuilder()
            .outside("# Workshop planning — 2026-03-14\n")
            .outside("\n").item("w:1", at = "2026-03-14T17:40:00Z", leadIn = "**17:40** _Sarah Mendez joined the group_", flags = listOf("system"))
            .outside("\n").item("w:2", at = "2026-03-14T08:16:00Z", leadIn = "**08:16** Maya Reeves: ", words = "Shall we book the room for Thursday?", author = maya)
            .outside("\n").item(
                "w:3", at = "2026-03-14T08:19:00Z",
                leadIn = "> _Maya Reeves: Shall we book the room for Thursday?_\n**08:19** Jamie Lopez: ",
                words = "Thursday works. I'll bring the slides.", tail = " _(edited)_ [👍 2]",
                author = jamie, flags = listOf("edited"), parent = DocumentItemParentView(id = "w:2", at = "2026-03-14T08:16:00Z", authorName = "Maya Reeves"),
            )
            .outside("\n").item("w:4", at = "2026-03-14T08:21:00Z", leadIn = "**08:21** You: ", words = "Can someone send the agenda before lunch?", author = self, flags = listOf("fromSelf"))
            .outside("\n").item(
                "w:5", at = "2026-03-14T08:24:00Z",
                leadIn = "> _You: Can someone send the agenda before lunch?_\n**08:24** Maya Reeves: ",
                words = "Agenda attached. @Robin please check item 3, it moved to **10:30**.",
                author = maya, flags = listOf("mentionsSelf", "repliesToSelf"), parent = DocumentItemParentView(id = "w:4", at = "2026-03-14T08:21:00Z", authorName = "You"),
            )
            .outside("\n").item("w:6", at = "2026-03-14T08:25:00Z", leadIn = "**08:25** Maya Reeves: [document: agenda.pdf]", author = maya)
            .outside("\n").item(
                "w:7", at = "2026-03-14T08:30:00Z", leadIn = "**08:30** Room bot: ", words = "Room B is booked for Thursday, 10:00 to 12:00.",
                author = DocumentItemAuthorView(name = "Room bot", kind = "agent"), flags = listOf("automated"),
            )
            .outside("\n").item(
                "w:8", at = "2026-03-14T09:02:00Z", leadIn = "**09:02** David Lin: (forwarded from Riverside Estate) ",
                words = "Parking is behind the building; the gate code is on the booking email.", author = david,
            )
            .outside("\n"),
    )

    @Test fun document_items_chat_light() = capture("document_items_chat_light", dark = false) { Screen(chatDay()) }

    @Test fun document_items_chat_dark() = capture("document_items_chat_dark", dark = true) { Screen(chatDay()) }

    @Test fun document_items_chat_large_font_light() = capture("document_items_chat_large_font_light", dark = false, fontScale = 1.6f) { Screen(chatDay()) }

    /** Opened at one message: the list starts there and the message is tinted and outlined. */
    @Test fun document_items_chat_opened_at_item_dark() = capture("document_items_chat_opened_at_item_dark", dark = true) {
        Screen(chatDay(), focusItemId = "w:5")
    }

    // MARK: - A chat day with a transcribed voice note

    private fun voiceNoteDay() = bundle(
        sourceId = "chat:demo", sourceName = "Chat", documentType = "conversation",
        title = "Maya Reeves", externalId = "maya:2026-03-14", people = 2, itemNoun = "message",
        body = ItemBodyBuilder()
            .outside("# Maya Reeves — 2026-03-14\n")
            .outside("\n").item("v:1", at = "2026-03-14T17:40:00Z", leadIn = "**17:40** Maya Reeves: ", words = "The marathon entry form is open until Friday.", author = maya)
            .outside("\n").item(
                "v:2", at = "2026-03-14T17:46:00Z", leadIn = "**17:46** Maya Reeves: [Voice note, 0:21]: ",
                words = "I read the rules twice. We each need a photo, a start time and the club name, so could you pick a start time for both of us?",
                author = maya, transcribed = true,
            )
            .outside("\n").item(
                "v:3", at = "2026-03-14T17:51:00Z", leadIn = "**17:51** You: [Voice note, 0:04]: ",
                words = "Let us take the second wave, it starts at nine.", author = self, flags = listOf("fromSelf"), transcribed = true,
            )
            .outside("\n").item("v:4", at = "2026-03-14T17:52:00Z", leadIn = "**17:52** Maya Reeves: ", words = "Second wave it is.", author = maya)
            .outside("\n"),
    )

    @Test fun document_items_voice_note_light() = capture("document_items_voice_note_light", dark = false) { Screen(voiceNoteDay()) }

    @Test fun document_items_voice_note_dark() = capture("document_items_voice_note_dark", dark = true) { Screen(voiceNoteDay()) }

    // MARK: - A notes day

    private fun notesDay() = bundle(
        sourceId = "omnesis-notes:local", sourceName = "Notes", documentType = "note",
        title = "Notes — 2026-03-14", externalId = "2026-03-14", itemNoun = "note",
        body = ItemBodyBuilder()
            .item("n:1", at = "2026-03-14T07:45:00Z", leadIn = "## 07:45 · android\n\n", words = "Book the **studio** for Friday.", author = self)
            .outside("\n\n")
            .item(
                "n:2", at = "2026-03-14T12:10:00Z", leadIn = "## 12:10 · android-watch · Riverside Estate\n\n",
                words = "Ask Jamie about the Q4 budget review:\n\n- headcount\n- storage costs", author = self,
            )
            .outside("\n\n")
            .item("n:3", at = "2026-03-14T18:30:00Z", leadIn = "## 18:30\n\n", words = "Marathon entry form is due Sunday.", author = self, flags = listOf("edited")),
    )

    @Test fun document_items_notes_light() = capture("document_items_notes_light", dark = false) { Screen(notesDay()) }

    @Test fun document_items_notes_dark() = capture("document_items_notes_dark", dark = true) { Screen(notesDay()) }

    // MARK: - An assistant conversation, each turn inside a literal fence

    private fun conversation() = bundle(
        sourceId = "omnesis-chat:local", sourceName = "Conversations", documentType = "conversation",
        title = "Planning the workshop", externalId = "conv-1:2026-03-14", itemNoun = "turn",
        body = ItemBodyBuilder()
            .outside("# Planning the workshop")
            .outside("\n\n")
            .item("t:1", at = "2026-03-14T09:10:00Z", leadIn = "**09:10 · You**\n\n```text\n", words = "What is still open for Thursday's workshop?", tail = "\n```", author = self, flags = listOf("fromSelf"))
            .outside("\n\n")
            .item(
                "t:2", at = "2026-03-14T09:10:00Z", leadIn = "**09:10 · Agent (Omnesis)**\n\n```text\n",
                words = "Two things are open:\n1. The agenda needs a final check of item 3.\n2. Nobody has confirmed catering with Stellar Sound.",
                tail = "\n```", author = DocumentItemAuthorView(name = "Omnesis", kind = "agent"), flags = listOf("automated"),
                parent = DocumentItemParentView(id = "t:1", at = "2026-03-14T09:10:00Z", authorName = "You"),
            ),
    )

    @Test fun document_items_conversation_light() = capture("document_items_conversation_light", dark = false) { Screen(conversation()) }

    // MARK: - A call log: items without words

    private fun callLog() = bundle(
        sourceId = "android-call-log:local", sourceName = "Call log", documentType = "activity",
        title = "Calls — 2026-03-14", externalId = "calls:2026-03-14", people = 3, itemNoun = "call",
        body = ItemBodyBuilder()
            .outside("# Calls — 2026-03-14\n\n**Total:** 3 calls, 12m 40s\n")
            .outside("\n").item("c:1", at = "2026-03-14T09:14:00Z", leadIn = "- 09:14 Incoming Phone ← Maya Reeves, 5m 2s", author = maya)
            .outside("\n").item("c:2", at = "2026-03-14T11:40:00Z", leadIn = "- 11:40 Outgoing Video → Jamie Lopez, 7m 38s", author = DocumentItemAuthorView(isSelf = true), flags = listOf("fromSelf"))
            .outside("\n").item("c:3", at = "2026-03-14T16:05:00Z", leadIn = "- 16:05 Incoming Phone ← +1 (555) 010-0142, Missed", author = DocumentItemAuthorView(name = "+1 (555) 010-0142")),
    )

    @Test fun document_items_call_log_light() = capture("document_items_call_log_light", dark = false) { Screen(callLog()) }

    @Test fun document_items_call_log_dark() = capture("document_items_call_log_dark", dark = true) { Screen(callLog()) }

    // MARK: - Replies to another day, and to a message that can no longer be opened

    private fun nextDay() = bundle(
        sourceId = "chat:demo", sourceName = "Chat", documentType = "conversation",
        title = "Workshop planning", externalId = "workshop:2026-03-15", people = 3, itemNoun = "message",
        body = ItemBodyBuilder()
            .outside("# Workshop planning — 2026-03-15\n")
            .outside("\n").item(
                "w:20", at = "2026-03-15T07:55:00Z",
                leadIn = "> _Maya Reeves: Agenda attached. @Robin please check item 3, it moved to 10:30._\n**07:55** You: ",
                words = "Checked. Item 3 is fine at 10:30.", author = self, flags = listOf("fromSelf"),
                parent = DocumentItemParentView(
                    id = "w:5", documentId = "doc-workshop:2026-03-14", title = "Workshop planning", at = "2026-03-14T08:24:00Z", authorName = "Maya Reeves",
                ),
            )
            .outside("\n").item(
                "w:21", at = "2026-03-15T17:46:00Z", leadIn = "**17:46** Jamie Lopez: ", words = "Still on for the dry run?",
                author = jamie, parent = DocumentItemParentView(id = "w:0", at = "2026-02-27T16:40:00Z"),
            )
            .outside("\n").item(
                "w:22", at = "2026-03-15T08:06:00Z", leadIn = "**08:06** David Lin: ", words = "1. Yes, 14:00 in Room B.",
                author = david, parent = DocumentItemParentView(id = "w:21", at = "2026-03-15T17:46:00Z", authorName = "Jamie Lopez"),
            )
            .outside("\n").item(
                "w:23", at = "2026-03-15T17:52:00Z", leadIn = "> _a message in another chat_\n**17:52** Maya Reeves: ", words = "Booked. See the room list.",
                author = maya, parent = DocumentItemParentView(id = "r:7", documentId = "doc-rooms", title = "Room bookings"),
            ),
    )

    @Test fun document_items_cross_document_reply_light() = capture("document_items_cross_document_reply_light", dark = false) { Screen(nextDay()) }

    // MARK: - A thread over several days, from a gateway that names no noun

    private fun thread() = bundle(
        sourceId = "tracker:demo", sourceName = "Tracker", documentType = "thread",
        title = "Import fails on empty rows", externalId = "tracker:412", people = 3, itemNoun = null,
        body = ItemBodyBuilder()
            .outside("# Import fails on empty rows\n\n")
            .item(
                "c:1", at = "2026-03-12T16:40:00Z", leadIn = "**maya-r commented** (2026-03-12 16:40)\n",
                words = "The importer stops at the first empty row of the 2,000-row sample.", author = maya,
            )
            .outside("\n\n")
            .item("c:2", at = "2026-03-12T17:05:00Z", leadIn = "_jamie-l added the label `bug`_ (2026-03-12 17:05)", flags = listOf("system"))
            .outside("\n\n")
            .item(
                "c:3", at = "2026-03-13T09:12:00Z", leadIn = "**jamie-l commented** (2026-03-13 09:12)\n",
                words = "Reproduced. Skipping empty rows fixes it; a patch is up.", tail = "\n\n👍 2 · 🎉 1",
                author = jamie, parent = DocumentItemParentView(id = "c:1", authorName = "maya-r"),
            )
            .outside("\n\n")
            .item(
                "c:4", at = "2026-03-14T17:40:00Z", leadIn = "**You commented** (2026-03-14 17:40)\n",
                words = "Merged. Thanks both.", author = self, flags = listOf("fromSelf"),
                parent = DocumentItemParentView(id = "c:0"),
            ),
    )

    @Test fun document_items_multi_day_light() = capture("document_items_multi_day_light", dark = false) { Screen(thread()) }

    @Test fun document_items_multi_day_dark() = capture("document_items_multi_day_dark", dark = true) { Screen(thread()) }

    // MARK: - One part of a split day

    private fun splitDay() = bundle(
        sourceId = "chat:demo", sourceName = "Chat", documentType = "conversation",
        title = "Launch room (part 2 of 3)", externalId = "launch:2026-03-14#2", people = 2, itemNoun = "message",
        continuation = DocumentContinuationView(
            part = 2, parts = 3,
            documents = listOf(DocumentContinuationPart("doc-launch-1", 1), DocumentContinuationPart("doc-launch-2", 2), DocumentContinuationPart("doc-launch-3", 3)),
        ),
        body = ItemBodyBuilder()
            .outside("# Launch room — 2026-03-14 (part 2 of 3)\n")
            .outside("\n").item("l:900", at = "2026-03-14T13:02:00Z", leadIn = "**13:02** Jamie Lopez: ", words = "Build 42 is on the staging server.", author = jamie)
            .outside("\n").item("l:901", at = "2026-03-14T13:04:00Z", leadIn = "**13:04** Maya Reeves: ", words = "Smoke tests pass. Checking the import flow next.", author = maya)
            .outside("\n").item("l:902", at = "2026-03-14T13:09:00Z", leadIn = "**13:09** You: ", words = "Import works with the 2,000-row sample.", author = self, flags = listOf("fromSelf")),
    )

    @Test fun document_items_split_light() = capture("document_items_split_light", dark = false) { Screen(splitDay()) }

    @Test fun document_items_split_dark() = capture("document_items_split_dark", dark = true) { Screen(splitDay()) }
}
