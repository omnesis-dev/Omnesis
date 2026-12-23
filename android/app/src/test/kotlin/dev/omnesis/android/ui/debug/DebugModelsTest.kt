// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.transport.dto.debug.BootstrapBacklog
import dev.omnesis.android.transport.dto.debug.BootstrapSettings
import dev.omnesis.android.transport.dto.debug.BootstrapStatus
import dev.omnesis.android.transport.dto.debug.BrainRun
import dev.omnesis.android.transport.dto.debug.DebugWatch
import dev.omnesis.android.transport.dto.debug.DocumentGraph
import dev.omnesis.android.transport.dto.debug.GraphEdge
import dev.omnesis.android.transport.dto.debug.GraphVertex
import dev.omnesis.android.transport.dto.debug.InterestSignal
import dev.omnesis.android.transport.dto.debug.KnowledgeItem
import dev.omnesis.android.transport.dto.debug.KnowledgeWork
import dev.omnesis.android.transport.dto.debug.SpendRow
import dev.omnesis.android.transport.dto.debug.SqlResult
import dev.omnesis.android.transport.dto.debug.WatchLiveCursor
import java.time.LocalDate
import java.util.Locale
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DebugModelsTest {
    // --- Queries ---

    @Test
    fun aQueryRunAgainMovesToTheTopAndTheOldestIsForgotten() {
        val book = (1..60).fold(QueryBook()) { book, n -> book.ran("SELECT $n") }.ran(" SELECT 30 ")
        assertEquals(QueryBook.MAX_RECENT, book.recent.size)
        assertEquals("SELECT 30", book.recent.first())
        assertEquals(1, book.recent.count { it == "SELECT 30" })
        assertEquals(book, book.ran("  "))
    }

    @Test
    fun savingUnderANameReplacesWhatItHeld() {
        val book = QueryBook().save("Notes", "SELECT 1").save("Notes", "SELECT 2").save("", "SELECT 3")
        assertEquals(listOf(SavedQuery("Notes", "SELECT 2")), book.saved)
        assertTrue(book.forget("Notes").saved.isEmpty())
    }

    @Test
    fun csvQuotesWhatWouldBreakALine() {
        val result = SqlResult(listOf("name", "note"), rows = listOf(listOf(JsonPrimitive("Reeves, Maya"), JsonPrimitive("said \"hi\"\nbye")), listOf(JsonNull, JsonPrimitive(3))))
        assertEquals("name,note\r\n\"Reeves, Maya\",\"said \"\"hi\"\"\nbye\"\r\n,3\r\n", result.toCsv())
        assertEquals(2, Json.parseToJsonElement(result.toJson()).jsonArray.size)
    }

    @Test
    fun aNameIsQuotedOnlyWhenItHasToBe() {
        assertEquals("documents", sqlIdentifier("documents"))
        assertEquals("\"Heart Rate\"", sqlIdentifier("Heart Rate"))
        assertEquals("SELECT * FROM documents", insertIdentifier("SELECT * FROM", "documents"))
        assertEquals("documents", insertIdentifier("", "documents"))
    }

    // --- Runs ---

    @Test
    fun aRunReadsAsWhereItStands() {
        fun state(run: BrainRun) = run.state(now = 100)
        assertEquals(RunState.Gated, state(BrainRun("a", status = "completed", gateVerdict = "skip")))
        assertEquals(RunState.Completed, state(BrainRun("a", status = "completed", gateVerdict = "run")))
        assertEquals(RunState.Running, state(BrainRun("a", status = "pending", running = true)))
        assertEquals(RunState.Scheduled, state(BrainRun("a", status = "pending", fireAt = 200)))
        assertEquals(RunState.Retrying, state(BrainRun("a", status = "pending", attempts = 1, nextAttemptAt = 200)))
        assertEquals(RunState.Queued, state(BrainRun("a", status = "pending", nextAttemptAt = 50)))
        assertEquals(RunState.Unknown, state(BrainRun("a", status = "parked")))
    }

    @Test
    fun aTranscriptJoinsItsTextAndPairsEachCallWithItsResult() {
        val events = Json.parseToJsonElement(
            """[
              {"type":"agent.user.message","payload":{"text":"prompt"}},
              {"type":"agent.thinking.delta","payload":{"delta":"Let me "}},
              {"type":"agent.thinking.delta","payload":{"delta":"look."}},
              {"type":"agent.tool.start","payload":{"toolCallId":"1","tool":"search_documents","args":{"q":"tent"},"argsSummary":"tent"}},
              {"type":"agent.tool.start","payload":{"toolCallId":"2","tool":"fetch_document","args":{}}},
              {"type":"agent.tool.result","payload":{"toolCallId":"1","result":{"kind":"search"}}},
              {"type":"agent.from.the.future","payload":{"x":1}},
              "not an event",
              {"type":"agent.text.delta","payload":{"delta":"Do"}},
              {"type":"agent.text.delta","payload":{"delta":"ne"}},
              {"type":"agent.error","payload":{"message":"The model stopped answering"}}
            ]""",
        ).jsonArray
        val steps = transcriptSteps(events)
        assertEquals(TranscriptStep.Thought("Let me look."), steps[0])
        val first = steps[1] as TranscriptStep.Called
        assertEquals("tent", first.summary)
        assertEquals("""{"kind":"search"}""", first.result.toString())
        val second = steps[2] as TranscriptStep.Called
        assertNull(second.arguments)
        assertNull(second.result)
        assertEquals(TranscriptStep.Said("Done"), steps[3])
        assertEquals(TranscriptStep.Failed("The model stopped answering"), steps[4])
        assertEquals(5, steps.size)
    }

    @Test
    fun claimTagsLeaveThePageText() {
        assertEquals("The tent is **booked**.", withoutClaimTags("<claim id=\"a\" refs=\"source:1#x\">The tent is **booked**.</claim>"))
    }

    @Test
    fun onlyWaitingWorkIsCountedMostPressingFirst() {
        val work = listOf(
            KnowledgeWork("pending", "routine", "review", 4),
            KnowledgeWork("completed", "immediate", "change", 9),
            KnowledgeWork("pending", "immediate", "change", 1),
            KnowledgeWork("pending", "immediate", "change", 2, readiness = "derivation"),
            KnowledgeWork("pending", "someday", "review", 5),
        ).waiting()
        assertEquals(listOf("immediate" to 1, "immediate" to 2, "routine" to 4, "someday" to 5), work.map { it.tier to it.count })
        assertEquals(listOf(null, "derivation", null, null), work.map { it.readiness })
    }

    @Test
    fun aDeadlineReadsHoweverTheAgentWroteIt() {
        fun read(json: String) = taskDeadline(Json.parseToJsonElement(json))
        assertEquals(BrainDeadline("", LocalDate.of(2027, 1, 20), null), read("\"2027-01-20\""))
        assertEquals(BrainDeadline("by", LocalDate.of(2027, 1, 20), "early"), read("""{"type":"by","at":"2027-01-20T09:00:00.000Z","note":"early"}"""))
        assertEquals(BrainDeadline("any_time", null, null), read("""{"kind":"any_time","note":" "}"""))
        assertEquals(BrainDeadline("by", null, null), read("""{"type":"by","date":"soon"}"""))
        assertNull(read("null"))
        assertNull(read("12"))
        assertNull(taskDeadline(null))
    }

    @Test
    fun tasksAreOrderedByWhatTheReaderAsksFor() {
        fun task(id: String, updated: Long, fields: String) =
            KnowledgeItem(id = id, updatedAt = updated, canonicalFields = Json.parseToJsonElement(fields))
        val tasks = listOf(
            task("a", 1, """{"importance":0.9}"""),
            task("b", 3, """{"deadline":"2027-02-01","importance":0.2}"""),
            task("c", 2, """{"deadline":{"type":"by","date":"2027-01-20"}}"""),
        )
        assertEquals(listOf("b", "c", "a"), tasks.ordered(TaskSort.Updated).map { it.id })
        assertEquals(listOf("c", "b", "a"), tasks.ordered(TaskSort.Deadline).map { it.id })
        assertEquals(listOf("a", "b", "c"), tasks.ordered(TaskSort.Importance).map { it.id })
    }

    @Test
    fun thePaceIsStatedOnlyWhileReadingGoesOn() {
        val reading = BootstrapStatus(state = "running", settings = BootstrapSettings(maxRunsPerDay = 200, maxRuns = 5000), totalEnqueued = 4500)
        assertEquals(2L, reading.daysToRead(201))
        // The runs still allowed end the reading before the documents do.
        assertEquals(3L, reading.daysToRead(9000))
        assertNull(reading.daysToRead(0))
        assertNull(reading.copy(state = "off").daysToRead(201))
        assertNull(reading.copy(settings = null).daysToRead(201))
    }

    @Test
    fun aCountIsTakenAgainOnceItIsStale() {
        assertTrue(BootstrapBacklog(staleAfter = null).canRecount(1000))
        assertTrue(BootstrapBacklog(staleAfter = 1000).canRecount(1000))
        assertEquals(false, BootstrapBacklog(staleAfter = 1001).canRecount(1000))
    }

    @Test
    fun pagesNarrowByTextAndByReview() {
        val pages = listOf(
            KnowledgeItem(id = "a", title = "Boat hire", plainText = "Deposit due", validity = "current"),
            KnowledgeItem(id = "b", title = "Crew list", plainText = "One name open", validity = "stale"),
        )
        assertEquals(listOf("a", "b"), pages.matching(" ", onlyReview = false).map { it.id })
        assertEquals(listOf("a"), pages.matching("DEPOSIT", onlyReview = false).map { it.id })
        assertEquals(listOf("b"), pages.matching("", onlyReview = true).map { it.id })
    }

    @Test
    fun signalsNarrowByTextAndByDirection() {
        val signals = listOf(
            InterestSignal(polarity = 1, text = "Sailing news"),
            InterestSignal(polarity = -1, text = "Parking receipts", note = "Never sailing"),
        )
        assertEquals(2, signals.matching("sailing", null).size)
        assertEquals(listOf("Parking receipts"), signals.matching("sailing", false).map { it.text })
        assertEquals(listOf("Sailing news"), signals.matching("", true).map { it.text })
    }

    @Test
    fun spendAddsUpByWorkAndByDay() {
        val rows = listOf(
            SpendRow("2027-01-02", "worth-gate", promptTokens = 10, completionTokens = 1),
            SpendRow("2027-01-01", "synthesis", "Knowledge", runs = 2, promptTokens = 100, completionTokens = 5),
            SpendRow("2027-01-02", "synthesis", "Knowledge", runs = 1, promptTokens = 50, completionTokens = 5),
        )
        assertEquals(listOf("Knowledge" to 160L, "Worth gate" to 11L), rows.byWork().map { it.label to it.tokens })
        assertEquals(listOf("2027-01-01" to 105L, "2027-01-02" to 66L), rows.byDay())
    }

    @Test
    fun aMonthIsNamedAndAnythingElseIsLeftAlone() {
        assertEquals("December 2026", formatMonth("2026-12", Locale.ENGLISH))
        assertEquals("undated", formatMonth("undated", Locale.ENGLISH))
    }

    @Test
    fun aLongSeriesKeepsItsHighestValues() {
        val series = List(600) { if (it == 333) 9.0 else 1.0 }.downsample()
        assertEquals(60, series.size)
        assertEquals(9.0, series.max(), 0.0)
    }

    // --- Watches ---

    @Test
    fun aWatchDefinitionReadsAsItsSteps() {
        val steps = watchSteps(Json.parseToJsonElement("""{"watch":{"nodes":[{"id":"mail","type":"source.document"},{"id":"paid","type":"judge","inputs":{"mail":{"role":"arm"}}},{"type":"no id"}]}}"""))
        assertEquals(listOf("mail", "paid"), steps.map { it.id })
        assertEquals(listOf("mail"), steps[1].inputs)
        assertTrue(watchSteps(JsonPrimitive("else")).isEmpty())
        assertTrue(watchSteps(null).isEmpty())
    }

    @Test
    fun aWatchIsBehindByWhatItHasNotRead() {
        assertEquals(5, DebugWatch("w", live = WatchLiveCursor(10)).behind(15))
        assertEquals(0, DebugWatch("w", live = WatchLiveCursor(20)).behind(15))
        assertEquals(0, DebugWatch("w").behind(15))
    }

    // --- Graph ---

    private fun document(id: String, depth: Int = 0, type: String = "email") = GraphVertex(id, "document", depth, documentId = id, documentType = type)
    private fun person(id: String) = GraphVertex(id, "person", 1, personId = id)

    private val graph = DocumentGraph(
        seeds = listOf("a"),
        vertices = listOf(document("a"), document("b", 1), document("copy", 2), document("file", 1, "attachment"), person("maya"), person("jamie"), person("david")),
        edges = listOf(
            GraphEdge("a", "b", "references", directed = true),
            GraphEdge("copy", "a", "references", directed = true),
            GraphEdge("b", "copy", "duplicate-content"),
            GraphEdge("b", "maya", "sender"),
            GraphEdge("maya", "copy", "sender"),
            GraphEdge("a", "jamie", "mentioned"),
            GraphEdge("file", "david", "recipient"),
            GraphEdge("a", "file", "attachment"),
        ),
    )

    @Test
    fun duplicatesFoldIntoTheNearestOneWithAllTheirConnections() {
        val shown = graph.shown(GraphOptions())
        assertTrue("copy" !in shown.vertices)
        assertEquals(listOf("copy"), shown.merged.getValue("b").map { it.id })
        assertEquals(1, shown.neighbours("b").getValue("sender").size)
        val references = shown.neighbours("b").getValue("references")
        assertEquals(listOf(false, true), references.map { it.outgoing })
    }

    @Test
    fun theStartIsNeverFoldedAway() {
        val shown = graph.copy(seeds = listOf("copy")).shown(GraphOptions())
        assertEquals(listOf("copy"), shown.seeds)
        assertTrue("copy" in shown.vertices && "b" !in shown.vertices)
    }

    @Test
    fun hidingAConnectionHidesThePeopleOnlyItLedTo() {
        val noMentions = graph.shown(GraphOptions(showMentions = false))
        assertTrue("jamie" !in noMentions.vertices && "maya" in noMentions.vertices)
        val noAttachmentPeople = graph.shown(GraphOptions(hideAttachmentPeople = true))
        assertTrue("david" !in noAttachmentPeople.vertices && "file" in noAttachmentPeople.vertices)
    }

    @Test
    fun everythingStaysWithTheOptionsOff() {
        val shown = graph.shown(GraphOptions(collapseDuplicates = false))
        assertEquals(7, shown.vertices.size)
        assertEquals(8, shown.edges.size)
    }

    @Test
    fun aStartIsReadAsAnIdAnAddressOrWords() {
        val id = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d"
        assertEquals(GraphQuery.Document(id), graphQuery(" $id "))
        assertEquals(GraphQuery.Address("https://example.com/x"), graphQuery("https://example.com/x"))
        assertEquals(GraphQuery.Words("boat trip"), graphQuery("boat trip"))
        assertNull(graphQuery("  "))
    }
}
