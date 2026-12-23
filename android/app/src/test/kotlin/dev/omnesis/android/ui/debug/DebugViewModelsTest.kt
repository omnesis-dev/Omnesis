// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.SearchClient
import dev.omnesis.android.transport.client.TasksClient
import dev.omnesis.android.transport.dto.LabFlags
import dev.omnesis.android.transport.dto.debug.DebugStore
import dev.omnesis.android.transport.http.GatewayHttp
import java.time.LocalDate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DebugViewModelsTest {
    private val server = MockWebServer()
    private val answers = ConcurrentHashMap<String, MockResponse>()
    private val asked = CopyOnWriteArrayList<String>()

    private val gateway = object : DebugGateway {
        override val ownerActions = MutableStateFlow(true)
        private val clients by lazy {
            val http = GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok")
            GatewayClients(AdminClient(http), SearchClient(http), TasksClient(http))
        }

        override suspend fun <T> call(block: suspend GatewayClients.() -> T): T = clients.block()
    }

    @Before
    fun start() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                asked += "${request.method} ${request.path}"
                val path = request.requestUrl?.encodedPath.orEmpty()
                return answers["${request.method} $path"]?.clone() ?: MockResponse().setResponseCode(404).setBody("{}")
            }
        }
        server.start()
    }

    @After
    fun stop() {
        server.shutdown()
        Dispatchers.resetMain()
    }

    private fun answer(route: String, body: String, status: Int = 200) {
        answers[route] = MockResponse().setResponseCode(status).setBody(body)
    }

    private fun <T> Flow<T>.await(ready: (T) -> Boolean): T = runBlocking { withTimeout(10_000) { first(ready) } }

    @Test
    fun performanceShowsWhatItHasWhenThePartsAreMissing() = runBlocking {
        answer("GET /admin/metrics", """{"routes":[{"route":"GET /search","count":2,"totalP95":40}]}""")
        val vm = DebugActivityViewModel(gateway)
        vm.select(ActivityTab.Performance)
        vm.setWindow(900)
        vm.poll()
        val reading = vm.performance.value.value
        assertEquals("GET /search", reading?.metrics?.routes?.single()?.route)
        assertNull(reading?.scheduler)
        assertNull(reading?.vitals)
        assertTrue(asked.any { it.contains("/admin/metrics?window=900") })
        assertTrue(asked.none { it.contains("background-jobs") })
    }

    @Test
    fun aGatewayWithoutTheJobsRouteIsUnsupported() = runBlocking {
        val vm = DebugActivityViewModel(gateway)
        vm.poll()
        assertTrue(vm.jobs.value.unsupported)
    }

    @Test
    fun aBusyDatabaseIsToldApartAndCancellingStopsWaiting() {
        answer("GET /sqlite/catalog", """{"tables":[{"tableName":"documents","recordCount":3}]}""")
        answer("POST /sql", """{"error":"The queue is full","code":"QUEUE_FULL"}""", status = 503)
        val books = object : QueryBooks {
            val kept = mutableMapOf<DebugStore, QueryBook>()
            override fun read(store: DebugStore) = kept[store] ?: QueryBook()
            override fun write(store: DebugStore, book: QueryBook) { kept[store] = book }
        }
        val vm = DebugSqlViewModel(gateway, books, DebugStore.Sqlite, "SELECT 1")
        vm.run()
        val failed = vm.state.await { it.error != null }
        assertEquals(503, (failed.error as GatewayException.ServerError).status)
        assertEquals(listOf("SELECT 1"), books.kept[DebugStore.Sqlite]?.recent)

        answers["POST /sql"] = MockResponse().setBody("{}").setHeadersDelay(30, java.util.concurrent.TimeUnit.SECONDS)
        vm.run()
        assertTrue(vm.state.value.running)
        vm.cancel()
        assertEquals(false, vm.state.value.running)
        assertNull(vm.state.value.error)
    }

    @Test
    fun theLatestBriefStandsForItsDayWhenMovingAway() {
        answer("GET /admin/brain/morning-brief", """{"sent":{"day":"2027-03-01"},"items":[]}""")
        val vm = BrainMorningBriefViewModel(gateway) { LocalDate.of(2027, 3, 5) }
        vm.refresh()
        vm.brief.await { it.value != null }
        assertNull(vm.day.value)

        vm.shift(-1)
        assertEquals(LocalDate.of(2027, 2, 28), vm.day.value)
        vm.brief.await { it.value != null }
        assertTrue(asked.last().endsWith("/admin/brain/morning-brief?day=2027-02-28"))

        vm.latest()
        vm.brief.await { it.value != null }
        assertTrue(asked.last().endsWith("/admin/brain/morning-brief"))
    }

    @Test
    fun changingTheRunFilterAsksAgainFromTheFirstPage() {
        answer("GET /admin/brain/run-kinds", """{"items":[{"kind":"synthesis","label":"Knowledge"}]}""")
        answer("GET /admin/brain/runs", """{"items":[{"id":"r1","kind":"synthesis","status":"failed"}],"pageInfo":{"nextCursor":"n"}}""")
        val vm = BrainRunsViewModel(gateway)
        vm.runs.await { it.items.isNotEmpty() }
        assertEquals("Knowledge", vm.kinds.await { it.isNotEmpty() }.single().label)
        vm.setStatus("failed")
        vm.runs.await { it.items.isNotEmpty() && !it.first.loading }
        assertTrue(asked.last { it.contains("/brain/runs") }.let { it.contains("status=failed") && !it.contains("cursor") })
    }

    @Test
    fun pausingTheHistoryReadsTheNewStateBack() {
        answer("GET /admin/brain/bootstrap", """{"state":"off"}""")
        answer("PATCH /admin/config", """{"ok":true}""")
        val vm = BrainHistoryViewModel(gateway)
        vm.setEnabled(false)
        assertEquals("off", vm.status.await { it.value != null }.value?.state)
        assertNull(vm.action.await { !it.running }.error)
    }

    @Test
    fun anActionTheGatewayRefusesIsSaidAndNotShownAsDone() {
        answer("GET /admin/brain/bootstrap", """{"state":"unstarted"}""")
        answer("POST /admin/brain/bootstrap/start", """{"error":"Choose a model for the Brain first"}""", status = 409)
        val vm = BrainHistoryViewModel(gateway)
        vm.start()
        assertNotNull(vm.action.await { it.error != null }.error)
        assertNull(vm.status.value.value)
    }

    @Test
    fun theHistoryIsCountedAgainOnlyWhenAskedFor() {
        answer("GET /admin/brain/bootstrap/timeline", """{"pending":true,"months":[]}""")
        val vm = BrainHistoryViewModel(gateway)
        vm.timeline.await { it.value != null }
        assertTrue(asked.single { it.contains("timeline") }.endsWith("cached=1"))
        vm.measure()
        vm.timeline.await { !it.loading }
        assertTrue(asked.last { it.contains("timeline") }.endsWith("/timeline"))
    }

    @Test
    fun theBacklogIsCountedOnceWhereTheGatewayKeepsOne() = runBlocking {
        answer("GET /admin/brain/bootstrap", """{"state":"running"}""")
        answer("GET /admin/brain/bootstrap/backlog", """{"pending":true}""")
        val vm = BrainHistoryViewModel(gateway)
        vm.poll()
        vm.backlog.await { it.value != null }
        vm.poll()
        assertEquals(
            listOf("/admin/brain/bootstrap/backlog?cached=1", "/admin/brain/bootstrap/backlog"),
            asked.filter { it.contains("backlog") }.map { it.substringAfter(" ") },
        )
    }

    @Test
    fun aGatewayThatOrganizesKnowledgeIsNotAskedForABacklog() = runBlocking {
        answer("GET /admin/brain/bootstrap", """{"state":"running","mode":"knowledge"}""")
        val vm = BrainHistoryViewModel(gateway)
        vm.poll()
        assertTrue(asked.none { it.contains("backlog") })
    }

    @Test
    fun aTaskReadsWithWhateverPartsTheGatewayHas() {
        answer("GET /admin/brain/loops/l1", """{"loop":{"id":"l1","title":"Send the crew list"}}""")
        answer("GET /admin/brain/loops/l1/ledger", """{"items":[{"seq":1,"runId":"r1","note":"Created"}],"pageInfo":{}}""")
        val vm = BrainTaskViewModel(gateway, "l1")
        assertEquals("Send the crew list", vm.task.await { it.value != null }.value?.loop?.title)
        assertEquals("Created", vm.ledger.await { it.items.isNotEmpty() }.items.single().note)
        assertTrue(vm.observations.await { it.first.error != null }.first.unsupported)
        assertNull(vm.page.await { it.error != null }.value)
    }

    @Test
    fun aKindLeavesTheStatusOfAnotherBehind() {
        answer("GET /admin/brain/knowledge/library", """{"items":[],"pageInfo":{}}""")
        val vm = BrainKnowledgeViewModel(gateway)
        vm.setKind("loop")
        vm.setStatus("open")
        vm.items.await { !it.first.loading }
        assertTrue(asked.last().contains("kind=loop") && asked.last().contains("status=open"))
        vm.setKind("wiki")
        vm.items.await { !it.first.loading }
        assertTrue(asked.last().contains("kind=wiki") && !asked.last().contains("status="))
    }

    @Test
    fun aPersonsGraphStartsAtADocumentThatNamesThem() {
        answer("GET /people/p1/documents", """{"items":[{"id":"d1"}]}""")
        answer("GET /documents/d1/graph", """{"seeds":["doc:d1"],"vertices":[{"id":"doc:d1","kind":"document"},{"id":"person:p1","kind":"person","personId":"p1"}],"edges":[]}""")
        val vm = DebugGraphViewModel(gateway, SourceCatalog())
        vm.start(GraphStart.Person("p1", "Maya Reeves"))
        assertEquals(2, vm.graph.await { it.value != null }.value?.vertices?.size)
        vm.centre("doc:d1")
        vm.back()
        assertNotNull(vm.position.value.start)
        vm.back()
        assertNull(vm.position.value.start)
    }

    @Test
    fun onlyDepthAndLimitReadTheGraphAgain() {
        answer("GET /documents/d1/graph", """{"seeds":[],"vertices":[],"edges":[]}""")
        val vm = DebugGraphViewModel(gateway, SourceCatalog())
        vm.start(GraphStart.Document("d1"))
        vm.graph.await { it.value != null }
        fun reads() = asked.count { it.contains("/graph") }
        vm.setOptions(GraphOptions(showMentions = false))
        assertEquals(1, reads())
        vm.setOptions(GraphOptions(showMentions = false, depth = 2))
        vm.graph.await { !it.loading }
        assertEquals(2, reads())
        assertTrue(asked.last().contains("depth=2"))
    }

    @Test
    fun theBrainAndWatchesShowOnlyWhereTheyAreOn() {
        val off = debugSections(experimental = true, lab = LabFlags())
        assertTrue(DebugSection.Brain !in off && DebugSection.Watches !in off)
        assertTrue(DebugSection.Brain !in debugSections(experimental = false, lab = LabFlags(brain = true)))
        assertEquals(DebugSection.entries, debugSections(experimental = true, lab = LabFlags(brain = true, watches = true)))
    }
}
