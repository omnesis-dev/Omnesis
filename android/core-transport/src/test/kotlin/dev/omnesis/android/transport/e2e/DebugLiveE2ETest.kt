// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.DebugClient
import dev.omnesis.android.transport.client.SearchClient
import dev.omnesis.android.transport.client.TaskAction
import dev.omnesis.android.transport.client.TasksClient
import dev.omnesis.android.transport.client.debug
import dev.omnesis.android.transport.dto.DoctorCheckStatus
import dev.omnesis.android.transport.dto.TaskMutationDto
import dev.omnesis.android.transport.dto.debug.CalendarEntry
import dev.omnesis.android.transport.dto.debug.DebugStore
import dev.omnesis.android.transport.http.postJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.temporal.ChronoUnit

/**
 * The Debug area against a live gateway. Its types default every field, so a
 * renamed one would read as empty: each case asserts on what has to be there.
 */
class DebugLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var admin: AdminClient
    private lateinit var debug: DebugClient
    private lateinit var tasks: TasksClient

    @Before
    fun setUp() {
        live = LiveGateway.open()
        admin = AdminClient(live.http)
        debug = admin.debug
        tasks = TasksClient(live.http)
    }

    /** Runs [block] with the Brain and Tasks on, and puts both back as they were. */
    private suspend fun withBrain(block: suspend () -> Unit) {
        val before = admin.lab().features.associate { it.id to it.enabled }
        val products = listOf("brain", "tasks")
        products.forEach { admin.setLabFeature(it, true) }
        try {
            block()
        } finally {
            products.forEach { admin.setLabFeature(it, before.getValue(it)) }
        }
    }

    private suspend fun createTask(title: String): String =
        live.http.postJson<JsonObject, TaskMutationDto>("tasks", buildJsonObject { put("title", title) }).task!!.id

    @Test
    fun theGatewayExaminesItself() = runBlocking<Unit> {
        val report = debug.gatewayDoctor()
        assertEquals(DoctorCheckStatus.Pass, report.checks.single { it.id == "gateway.reachable" }.status)
        assertTrue(report.checks.all { it.section.isNotBlank() && it.message.isNotBlank() })
        assertEquals(report.summary.errors == 0, report.ok)
    }

    @Test
    fun theCalendarShowsAndOpensDates() = runBlocking<Unit> {
        // The corpus sits in 2025; the gateway answers at most 400 days at a time.
        val from = Instant.parse("2025-05-01T00:00:00Z")
        val page = debug.calendarPage(from.toEpochMilli(), from.plus(300, ChronoUnit.DAYS).toEpochMilli(), "Europe/Rome")
        val dated = page.items.filter { it.origin == "projection" }
        assertTrue(dated.isNotEmpty())
        assertTrue(dated.all { it.isComplete() && it.projection?.documentId != null && it.projection?.sourceId != null })
        val kind = dated.first().kind
        val narrowed = debug.calendarPage(
            from.toEpochMilli(),
            from.plus(300, ChronoUnit.DAYS).toEpochMilli(),
            "Europe/Rome",
            kinds = listOf(kind),
        )
        assertTrue(narrowed.items.isNotEmpty() && narrowed.items.all { it.kind == kind })
        // A date a document's own fields carry has no page of its own; the entry already says everything.
        failure<GatewayException.NotFound> { debug.calendarItem(dated.first().id, "Europe/Rome") }

        // The gateway leaves out the mentions it judged to be noise, so the first few may not open.
        val rows = debug.query(DebugStore.Sqlite, "SELECT id FROM document_extracted_dates ORDER BY id LIMIT 30").rows
        val mention = rows.firstNotNullOf { row ->
            val id = "dm_" + (row.single() as JsonPrimitive).content.padStart(16, '0')
            runCatching { debug.calendarItem(id, "Europe/Rome").item }.getOrNull()
        }
        assertEquals("mention", mention.origin)
        assertTrue(mention.isComplete())
        assertTrue(mention.mention?.text.orEmpty().isNotBlank())
    }

    private fun CalendarEntry.isComplete() = label.isNotBlank() && kind.isNotBlank() && start > 0 && endExclusive >= start

    @Test
    fun bothDatabasesAnswerReadsAndRefuseWrites() = runBlocking<Unit> {
        val documents = debug.query(DebugStore.Sqlite, "SELECT id, title FROM documents LIMIT 2")
        assertEquals(listOf("id", "title"), documents.columns)
        assertEquals(2, documents.rows.size)
        assertEquals(2, documents.rowCount)
        // A computed column has no declared type.
        for (store in DebugStore.entries) {
            assertEquals(JsonPrimitive(1), debug.query(store, "SELECT 1 AS one").rows.single().single())
        }
        assertEquals(400, failure<GatewayException.ServerError> { debug.query(DebugStore.Sqlite, "DELETE FROM documents") }.status)

        for (store in DebugStore.entries) {
            val table = debug.catalog(store).first { (it.recordCount ?: 0) > 0 }
            assertTrue(table.columns.isNotEmpty() && table.exampleQueries.isNotEmpty())
            val detail = debug.table(store, table.tableName)
            assertEquals(table.tableName, detail.catalog.tableName)
            assertTrue(detail.sampleRows.isNotEmpty())
            assertEquals(detail.sampleColumns.size, detail.sampleRows.first().size)
            assertEquals(14, debug.tableActivity(store, table.tableName).days)
        }
        assertTrue(debug.tableActivity(DebugStore.Sqlite, "documents").points.any { it.count > 0 })
    }

    @Test
    fun theGatewayReportsItsWork() = runBlocking<Unit> {
        val jobs = debug.backgroundJobs()
        assertNotNull(jobs.generatedAt)
        assertTrue(jobs.jobs.all { it.displayName.isNotBlank() && it.cadence.mode.isNotBlank() && it.observation.state.isNotBlank() })
        assertTrue(jobs.jobs.any { it.observation.lastTickAt != null })
        val metrics = debug.metrics(3600)
        assertTrue(metrics.routes.any { it.route.isNotBlank() && it.count > 0 && it.totalP95 > 0 })
        assertTrue(metrics.writerQueue.samples.isNotEmpty())
        val scheduler = debug.schedulerMetrics(3600)
        assertTrue(scheduler.userSla.budgetMs > 0)
        assertTrue(scheduler.perRunner.any { it.runner == "writer" })
        assertTrue(scheduler.perTask.any { it.name.isNotBlank() && it.count > 0 })
        val vitals = debug.processVitals(3600)
        assertTrue(vitals.memory.current!!.rssBytes > 0)
        assertTrue(vitals.eventLoop.samples.isNotEmpty() && vitals.cpu.samples.isNotEmpty())
    }

    @Test
    fun aDocumentIsConnectedToItsPeople() = runBlocking<Unit> {
        val search = SearchClient(live.http)
        val hit = search.personDocuments(search.people("Jane Doe", limit = 1).single().id).first()
        val graph = debug.documentGraph(hit.id, depth = 2, fanout = 10)
        assertEquals(1, graph.seeds.size)
        assertTrue(graph.vertices.single { it.id == graph.seeds.single() }.title.orEmpty().isNotBlank())
        assertTrue(graph.vertices.any { it.personId != null && it.canonicalName.orEmpty().isNotBlank() })
        assertTrue(graph.edges.all { it.from.isNotBlank() && it.to.isNotBlank() && it.type.isNotBlank() })
        val row = debug.query(
            DebugStore.Sqlite,
            "SELECT id, source_url FROM documents WHERE source_url LIKE 'https://%' LIMIT 1",
        ).rows.single().map { (it as JsonPrimitive).content }
        assertTrue(row[0] in debug.documentIdsForUrl(row[1]))
        assertTrue(debug.documentIdsForUrl("https://example.com/nowhere").isEmpty())
    }

    @Test
    fun theWatchEngineExplainsAWatch() = runBlocking<Unit> {
        val id = live.fixture.watchId
        val report = debug.watchReport()
        assertTrue(report.health.active >= 1)
        assertNotNull(report.health.liveness.lastEvaluatedAt)
        val listed = debug.watches().watches.single { it.id == id }
        assertEquals("file-new-invoices", listed.name)
        val watch = debug.watch(id)
        assertEquals(id, watch.id)
        assertNotNull(watch.dsl)
        assertEquals("source.document_event", debug.watchState(id).nodes.single { it.id == "mail" }.type)
        val forced = debug.watchHistory(id).single { it.forced }
        assertEquals("fired", forced.outcome)
        assertEquals("mail", forced.nodes.single().nodeId)
        assertTrue(forced.firings.single().forced)
        assertTrue(debug.judgeExchanges(id).isEmpty())
    }

    @Test
    fun theBrainShowsItsRuns() = runBlocking<Unit> {
        withBrain {
            val runs = eventually("a finished run", { debug.brainRuns(null, "completed", null) }) { it.items.isNotEmpty() }
            val run = runs.items.first()
            assertTrue(debug.brainRunKinds().any { it.kind == run.kind && it.label.isNotBlank() })
            assertTrue(debug.brainPulse().counts.totalRuns > 0)
            val compile = debug.brainRuns("subscription_compile", null, null).items.first()
            val detail = debug.brainRun(compile.id)
            assertEquals("subscription_compile", detail.run.kind)
            assertNotNull(detail.run.completedAt)
            assertTrue(detail.run.usage!!.promptTokens > 0)
            val transcript = debug.brainTranscript(detail.transcripts.first().fileName)
            assertTrue(transcript.prompt.isNotBlank() && transcript.finalText.isNotBlank() && transcript.events.isNotEmpty())
            assertEquals("completed", transcript.outcome)
            val budget = debug.brainBudget()
            val spend = debug.brainSpend(14)
            assertTrue(spend.any { it.promptTokens > 0 && it.mechanismLabel.orEmpty().isNotBlank() })
            // The budget counts today alone, and midnight may have passed since the run.
            if (spend.any { it.day == LocalDate.now().toString() }) assertTrue(budget.usedTokens > 0)
            assertTrue(debug.brainCalibration().families.all { it.family.isNotBlank() && it.bins.isNotEmpty() })
            debug.brainNotes()
            // The scripted model observes nothing, so there is no brief either.
            assertTrue(debug.brainObservations(null, null).items.isEmpty())
            assertTrue(debug.wouldPush().isEmpty())
            assertNull(debug.morningBrief(null).sent)
            failure<GatewayException.NotFound> { debug.brainObservation("missing") }
        }
    }

    @Test
    fun aTaskHasABrainRecord() = runBlocking<Unit> {
        withBrain {
            val title = "Return the fictional projector"
            val id = createTask(title)
            assertEquals(title, debug.brainTask(id).loop.title)
            assertEquals("open", debug.brainTask(id).loop.state)
            assertEquals("Created", debug.brainTaskLedger(id, null).items.single().note)
            assertTrue(debug.brainTaskObservations(id, null).items.isEmpty())
            assertTrue(debug.brainTaskScheduled(id, null).items.isEmpty())
            assertTrue(debug.brainInterest().signals.any { it.text == title && it.polarity == 1 })
            assertEquals("projector", debug.interestLookup("projector").text)

            val page = eventually("the task's page", { debug.knowledge("loop", "open", null) }) { found ->
                found.items.any { it.id == id }
            }
            assertEquals("loop", page.items.first { it.id == id }.kind)
            val node = eventually("the task's node", { runCatching { debug.knowledgeNode(id) }.getOrNull() }) { it != null }!!
            assertEquals(title, node.title)
            assertEquals("current", node.validity)
            assertTrue(debug.knowledgeHistory(id).any { it.title == title && it.revision >= 1 })
            debug.knowledgeConnections(id, null)
            tasks.act(id, TaskAction.Delete)
            val retired = debug.knowledge("loop", "retired", null).items.single { it.title == title }
            assertEquals("retired-loop", retired.libraryType)
            assertEquals(title, debug.retiredTask(retired.id).title)
            failure<GatewayException.NotFound> { debug.brainTask(id) }
        }
    }

    @Test
    fun readingTheHistoryIsStartedPausedAndResumed() = runBlocking<Unit> {
        withBrain {
            assertTrue(debug.bootstrap().state.isNotBlank())
            debug.startBootstrap()
            assertNotNull(debug.bootstrap().startedAt)
            debug.setBootstrapEnabled(false)
            assertTrue(debug.bootstrap().state != "running")
            debug.setBootstrapEnabled(true)
            assertEquals("running", debug.bootstrap().state)
            val counted = debug.bootstrapTimeline(cachedOnly = false)
            assertTrue(counted.months.all { it.month.matches(Regex("""\d{4}-\d{2}""")) } && counted.months.isNotEmpty())
            assertFalse(debug.bootstrapTimeline(cachedOnly = true).pending)

            val status = eventually("work to wait", debug::knowledgeStatus) { it.work.any { work -> work.status == "pending" } }
            val group = status.work.first { it.status == "pending" }
            val waiting = debug.pendingWork(group.tier, group.reason, group.readiness, null)
            assertTrue(waiting.items.isNotEmpty() && waiting.items.all { it.nodeId.isNotBlank() })
            // The scripted model settles nothing, so the first batch may never form.
            debug.knowledgeBatches("all", null, null, null).items.firstOrNull()?.let { listed ->
                val batch = debug.knowledgeBatch(listed.id)
                assertTrue(batch.reasons.isNotEmpty() && batch.frontier.isNotEmpty())
            }
            // No decision model is assigned, so nothing was judged.
            assertTrue(debug.knowledgeDecisions(null).items.isEmpty())
            failure<GatewayException.NotFound> { debug.knowledgeDecision("missing") }
        }
    }
}
