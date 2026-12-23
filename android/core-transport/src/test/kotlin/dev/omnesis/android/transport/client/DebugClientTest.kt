// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.debug.DebugStore
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class DebugClientTest {
    @get:Rule val gateway = AdminGatewayRule()

    private val debug get() = gateway.client.debug

    private fun <T> answer(body: String, read: suspend DebugClient.() -> T): Pair<T, RecordedRequest> {
        gateway.server.enqueue(MockResponse().setBody(body))
        val value = runBlocking { debug.read() }
        return value to gateway.server.takeRequest()
    }

    private fun RecordedRequest.query(name: String) = requestUrl?.queryParameter(name)

    @Test
    fun calendarReadsEitherWayOfWritingAnInstant() {
        val (page, request) = answer(
            """{"items":[
                {"id":"a","label":"Marathon entry closes","origin":"projection","kind":"deadline","precision":"day",
                 "start":"2027-03-01T00:00:00.000Z","endExclusive":1803945600000,"allDay":true,"projection":{"documentId":"d1"}},
                {"id":"b","origin":"something-new","surprise":{"x":1}}
              ],"nextCursor":"c2"}""",
        ) { calendarPage(1, 2, "Europe/Lisbon", setOf("deadline", "expiry"), null) }

        assertEquals(1803859200000, page.items[0].start)
        assertEquals(1803945600000, page.items[0].endExclusive)
        assertEquals("something-new", page.items[1].origin)
        assertEquals(0, page.items[1].start)
        assertEquals("c2", page.nextCursor)
        assertEquals("/temporal/window", request.requestUrl?.encodedPath)
        assertEquals("deadline,expiry", request.query("kinds"))
        assertEquals("Europe/Lisbon", request.query("timeZone"))
        assertNull(request.query("cursor"))
    }

    @Test
    fun queryKeepsEveryCellAsItCame() {
        val (result, request) = answer("""{"columns":["a","b"],"rows":[[1,null],["x",2.5]],"rowCount":2,"truncated":true,"rowCap":2}""") {
            query(DebugStore.Analytics, "SELECT 1")
        }
        assertEquals(listOf(JsonPrimitive(1), JsonNull), result.rows[0])
        assertEquals(2, result.rowCap)
        assertEquals("POST", request.method)
        assertEquals("/analytics/sql", request.requestUrl?.encodedPath)
        assertTrue(request.body.readUtf8().contains("SELECT 1"))
    }

    @Test
    fun jobsAndMetricsReadWithAlmostNothingInThem() {
        assertEquals("", answer("""{"jobs":[{"id":"j1"}]}""") { backgroundJobs() }.first.jobs.single().observation.state)
        assertEquals(0.0, answer("{}") { metrics(300) }.first.writerQueue.peakDepth, 0.0)
        assertTrue(answer("""{"perRunner":null}""") { schedulerMetrics(300) }.first.perRunner.isEmpty())
        assertNull(answer("""{"cpu":{"current":null}}""") { processVitals(300) }.first.cpu.current)
    }

    @Test
    fun runsSendTheirFiltersAndReadTheNextCursor() {
        val (page, request) = answer(
            """{"items":[{"id":"r1","kind":"synthesis","status":"pending","enqueuedAt":"2027-01-11T08:00:00.000Z",
                "trigger":{"type":"email","documentId":"d1"}}],"pageInfo":{"hasMore":true,"nextCursor":"n"}}""",
        ) { brainRuns("synthesis", null, "c") }
        assertEquals("email", page.items.single().trigger?.type)
        assertEquals("n", page.nextCursor)
        assertEquals("synthesis", request.query("kind"))
        assertNull(request.query("status"))
        assertEquals("c", request.query("cursor"))
    }

    @Test
    fun aCursorBesideTheItemsReadsTheSame() {
        assertEquals("n", answer("""{"items":[],"nextCursor":"n"}""") { knowledgeConnections("page", null) }.first.nextCursor)
    }

    @Test
    fun bothDecisionLedgersReadAsOne() {
        val (detail, _) = answer(
            """{"run":{"id":"r1"},
                "decisions":[{"id":"1","purpose":"worth","verdict":"skip","request":{"q":1},"subjectDoc":{"id":"d","title":"Parking receipt"}}],
                "knowledgeDecisions":[{"id":"2","purpose":"discovery","recommendation":"inspect","input":{"availability":"available","request":{"q":2}}}]}""",
        ) { brainRun("r1") }
        assertEquals("skip", detail.decisions.single().outcome)
        assertEquals("Parking receipt", detail.decisions.single().title)
        assertEquals("inspect", detail.knowledgeDecisions.single().outcome)
        assertEquals("""{"q":2}""", detail.knowledgeDecisions.single().judgedInput.toString())
    }

    @Test
    fun historyMonthsReadFromBothGatewayGenerations() {
        val current = answer(
            """{"mode":"knowledge","months":[{"month":"2026-12","interpretation":{"considered":3,"gated":1,"deferred":1,"failed":1,"pending":4}}]}""",
        ) { bootstrapTimeline(cachedOnly = true) }
        assertEquals(4, current.first.months.single().read)
        assertEquals(6, current.first.months.single().remaining)
        assertEquals("1", current.second.query("cached"))

        val older = answer("""{"months":[{"month":"2026-11","reviewed":5,"gated":2,"failed":1,"owed":3,"unscanned":4}]}""") {
            bootstrapTimeline(cachedOnly = false)
        }
        assertEquals(7, older.first.months.single().read)
        assertEquals(8, older.first.months.single().remaining)
        assertNull(older.second.query("cached"))
    }

    @Test
    fun pausingTheHistoryPatchesOnlyThatSetting() {
        val (_, request) = answer("""{"ok":true}""") { setBootstrapEnabled(false) }
        assertEquals("PATCH", request.method)
        assertEquals("/admin/config", request.requestUrl?.encodedPath)
        assertEquals("""{"brain":{"bootstrap":{"enabled":false}}}""", request.body.readUtf8())
    }

    @Test
    fun watchStateToleratesWhatItDoesNotKnow() {
        val (state, request) = answer(
            """{"asOf":{"at":1799686800000,"journalHead":9},"nodes":[{"id":"n","type":"condition.future","instances":[{"state":"armed","new":1}]}]}""",
        ) { watchState("a/b") }
        assertEquals("armed", state.nodes.single().instances.single().state)
        assertTrue(state.timers.isEmpty())
        assertEquals("/admin/watch/watches/a%2Fb/state", request.requestUrl?.encodedPath)
    }

    @Test
    fun aBriefReadsWithAnObservationThatIsGone() {
        val (brief, request) = answer(
            """{"sent":{"day":"2027-01-13","sentAt":"2027-01-13T07:30:00.000Z"},"items":[
                {"rank":1,"observationId":"o1","observation":{"id":"o1","summary":"Deposit due"}},
                {"rank":2,"observationId":"o7","observation":null}]}""",
        ) { morningBrief("2027-01-13") }
        assertEquals("2027-01-13", brief.sent?.day)
        assertEquals(listOf("Deposit due", null), brief.items.map { it.observation?.summary })
        assertEquals("/admin/brain/morning-brief", request.requestUrl?.encodedPath)
        assertEquals("2027-01-13", request.query("day"))

        val (none, latest) = answer("""{"sent":null,"items":[]}""") { morningBrief(null) }
        assertNull(none.sent)
        assertNull(latest.query("day"))
    }

    @Test
    fun batchesSendTheFiltersThatAreSet() {
        val (_, request) = answer("""{"items":[],"pageInfo":{}}""") { knowledgeBatches("active", "soon", null, null) }
        assertEquals("active", request.query("status"))
        assertEquals("soon", request.query("tier"))
        assertNull(request.query("reason"))
    }

    @Test
    fun aTaskReadsItsPartsFromTheirOwnRoutes() {
        val (detail, request) = answer(
            """{"loop":{"id":"l 1","title":"Send the crew list","deadline":{"type":"by","date":"2027-01-20"},"actors":[{"id":"p1","name":null}],
                "docs":[{"id":"d1","title":null}],"blockedBy":["l2"],"createdAt":"2027-01-11T09:00:00.000Z"},"provenance":{"workflow":null}}""",
        ) { brainTask("l 1") }
        assertEquals("Send the crew list", detail.loop.title)
        assertNull(detail.loop.actors.single().name)
        assertNull(detail.loop.docs.single().title)
        assertNull(detail.provenance?.workflow)
        assertEquals("/admin/brain/loops/l%201", request.requestUrl?.encodedPath)

        val page = """{"items":[{"id":"x","seq":3,"runId":"r1","note":"Created","summary":"Deposit due"}],"pageInfo":{"nextCursor":"n"}}"""
        val (ledger, ledgerRequest) = answer(page) { brainTaskLedger("l1", "c") }
        assertEquals("Created", ledger.items.single().note)
        assertEquals("/admin/brain/loops/l1/ledger", ledgerRequest.requestUrl?.encodedPath)
        assertEquals("c", ledgerRequest.query("cursor"))
        assertEquals("/admin/brain/loops/l1/observations", answer(page) { brainTaskObservations("l1", null) }.second.requestUrl?.encodedPath)
        assertEquals("/admin/brain/loops/l1/scheduled", answer(page) { brainTaskScheduled("l1", null) }.second.requestUrl?.encodedPath)
    }

    @Test
    fun waitingWorkIsAskedForByWhatItWaitsFor() {
        val (page, request) = answer(
            """{"items":[{"id":"w1","nodeId":"p1","subjectRef":null,"dueAt":1799830800000,"decisions":{"items":[],"truncated":true}}],"nextCursor":"n"}""",
        ) { pendingWork("soon", "change", "derivation", null) }
        assertNull(page.items.single().subjectRef)
        assertTrue(page.items.single().decisions.truncated)
        assertEquals("/admin/brain/knowledge/pending-work", request.requestUrl?.encodedPath)
        assertEquals("derivation", request.query("readiness"))
        assertNull(answer("""{"items":[]}""") { pendingWork("soon", "change", null, null) }.second.query("readiness"))
    }

    @Test
    fun theBacklogIsReadFromTheLastCountOrTakenAgain() {
        val (none, cached) = answer("""{"pending":true}""") { bootstrapBacklog(cachedOnly = true) }
        assertTrue(none.pending)
        assertNull(none.remaining)
        assertEquals("1", cached.query("cached"))
        val (count, again) = answer("""{"pending":false,"remaining":12,"computedAt":"2027-01-13T08:00:00.000Z"}""") { bootstrapBacklog(cachedOnly = false) }
        assertEquals(12L, count.remaining)
        assertNull(again.query("cached"))
    }

    @Test
    fun theLibraryNarrowsByStatus() {
        val (page, request) = answer("""{"items":[{"id":"retired-loop:l9","libraryType":"retired-loop","validity":null}],"pageInfo":{}}""") {
            knowledge("loop", "retired", null)
        }
        assertEquals("", page.items.single().validity)
        assertEquals("retired", request.query("status"))
        assertEquals("/admin/brain/knowledge/library/retired-loop%3Al9", answer("""{"id":"retired-loop:l9"}""") { retiredTask("retired-loop:l9") }.second.requestUrl?.encodedPath?.replace("retired-loop:", "retired-loop%3A"))
    }

    @Test
    fun behavioralNotesReadAsTheTextTheyAre() {
        val (notes, request) = answer("""{"content":"- Keep it short"}""") { brainNotes() }
        assertEquals("- Keep it short", notes.content)
        assertEquals("/admin/brain/notes", request.requestUrl?.encodedPath)
    }

    @Test
    fun anAddressReadsAsEveryDocumentCapturedFromIt() {
        val (ids, request) = answer("""{"matches":{"https://example.com/a":["d1","d2","d1"]}}""") { documentIdsForUrl("https://example.com/a") }
        assertEquals(listOf("d1", "d2"), ids)
        assertEquals("""{"urls":["https://example.com/a"]}""", request.body.readUtf8())
    }

    @Test
    fun aRouteTheGatewayLacksIsNotFound() {
        gateway.server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"not found"}"""))
        assertThrows(GatewayException.NotFound::class.java) { runBlocking { debug.watchReport() } }
    }

    @Test
    fun anAnswerOfAnotherShapeIsADecodingFailure() {
        gateway.server.enqueue(MockResponse().setBody("[]"))
        assertThrows(GatewayException.Decoding::class.java) { runBlocking { debug.brainPulse() } }
    }
}
