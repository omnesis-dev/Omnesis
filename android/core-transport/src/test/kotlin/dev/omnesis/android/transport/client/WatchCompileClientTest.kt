// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * Wire contract for a connected app's watch request before it is a watch: the list of requests
 * still compiling, the compile's transcript, and its live feed. Every read must degrade to "none"
 * on a gateway that predates it. All fixture data is invented.
 */
class WatchCompileClientTest {
    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun client() = WatchesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    @Test fun `lists compiling requests with the id the watch will keep`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {"requests":[
                  {"id":"req_1","watchId":"w_9","status":"compiling","condition":"An invoice from Stellar Sound arrives",
                   "label":null,"externalAgent":{"displayName":"Atlas","source":"oauth","narrativeName":"Atlas"},
                   "startedAt":1796700000000,"finishedAt":null,"compileRunId":null,"refusals":[]},
                  {"id":"run_2","status":"refused","condition":"Every message","label":"Noise",
                   "externalAgent":{"displayName":"Atlas"},"startedAt":1796600000000,"finishedAt":1796600005000,
                   "compileRunId":"run_2","refusals":[{"code":"too_broad","sentence":"Too broad."}],"brandNew":true}
                ]}
                """.trimIndent(),
            ),
        )

        val requests = client().agentRequests()

        assertEquals("/admin/watch/agents/requests", server.takeRequest().path)
        assertEquals(listOf(true, false), requests.map { it.compiling })
        assertEquals("w_9", requests[0].watchId)
        assertEquals("An invoice from Stellar Sound arrives", requests[0].title)
        assertEquals("Noise", requests[1].title)
        assertEquals("Atlas", requests[0].externalAgent.narrativeName)
    }

    @Test fun `a watch carries its short name when the gateway gives one`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {"watches":[
                  {"id":"w_1","name":"invoice-from-stellar-sound","status":"active","request":"An invoice from Stellar Sound arrives","label":"Stellar Sound invoices"},
                  {"id":"w_2","name":"parcel-ships","status":"active"}
                ]}
                """.trimIndent(),
            ),
        )

        val watches = client().list()

        assertEquals(listOf("Stellar Sound invoices", null), watches.map { it.label })
    }

    @Test fun `a queued request says its place and a refused one says why`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {"requests":[
                  {"id":"req_1","watchId":"w_9","status":"compiling","condition":"A parcel ships","label":null,
                   "externalAgent":{"displayName":"Atlas"},"startedAt":1796700000000,"finishedAt":null,
                   "compileRunId":null,"refusals":[],"queuedAhead":1},
                  {"id":"run_2","status":"refused","condition":"Everything","label":null,"externalAgent":{"displayName":"Atlas"},
                   "startedAt":1796600000000,"finishedAt":1796600005000,"compileRunId":"run_2",
                   "reasons":["It names nothing to watch."],"refusals":[{"code":"too_broad","sentence":"Too broad."}]}
                ]}
                """.trimIndent(),
            ),
        )

        val requests = client().agentRequests()

        assertEquals(1, requests[0].queuedAhead)
        assertTrue(requests[1].notCompiled)
        assertEquals("It names nothing to watch.", requests[1].whyNotCompiled)
    }

    @Test fun `a gateway without the requests route lists none`() = runTest {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Not found"}"""))

        assertTrue(client().agentRequests().isEmpty())
    }

    @Test fun `reads a compile transcript and says when it is done`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {"watchId":"w_9","runId":"run_1","state":"done","outcome":"compiled","watchStatus":"pending_approval",
                 "startedAt":1796700000000,"finishedAt":1796700004000,"truncated":true,"model":"example/compiler-1",
                 "entries":[{"seq":2,"at":1796700001000,"type":"assistant","payload":{},"kind":"reply","text":"Matching invoices."},
                            {"seq":1,"at":1796700000000,"type":"user","payload":{},"kind":"request","text":"Watch invoices"}]}
                """.trimIndent(),
            ),
        )

        val document = checkNotNull(client().compile("w_9"))

        assertEquals("/admin/watch/watches/w_9/compile", server.takeRequest().path)
        assertEquals(listOf(2, 1), document.entries.map { it.seq })
        assertTrue(document.truncated)
        assertEquals("pending_approval", document.done?.watchStatus)
        assertEquals("example/compiler-1", document.model)
        assertNull(document.queuedAhead)
    }

    @Test fun `a compile the gateway no longer holds reads as none`() = runTest {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Nothing is compiling for this watch."}"""))

        assertNull(client().compile("w_9"))
    }

    @Test fun `follows the live feed until it is done`() = runBlocking {
        server.enqueue(
            MockResponse().setHeader("Content-Type", "text/event-stream").setBody(
                "event: snapshot\ndata: {\"watchId\":\"w_9\",\"state\":\"compiling\",\"entries\":[{\"seq\":1,\"kind\":\"request\",\"text\":\"Watch invoices\"}]}\n\n" +
                    "event: beat\ndata: {}\n\n" +
                    "event: queue\ndata: {\"queuedAhead\":null}\n\n" +
                    "event: a-future-event\ndata: {}\n\n" +
                    "event: entry\ndata: {\"seq\":2,\"kind\":\"reply\",\"text\":\"Match\"}\n\n" +
                    "event: entry\ndata: {\"seq\":2,\"kind\":\"reply\",\"text\":\"Matching invoices\"}\n\n" +
                    "event: done\ndata: {\"outcome\":\"compiled\",\"watchStatus\":\"active\"}\n\n",
            ),
        )
        val source = WatchCompileEventSource(OkHttpClient(), server.url("/").toString(), "tok")

        val events = withTimeout(5_000) { source.follow("w_9").toList() }

        val request = server.takeRequest()
        assertEquals("/admin/watch/watches/w_9/compile/events", request.path)
        assertEquals("Bearer tok", request.getHeader("Authorization"))
        assertEquals(5, events.size)
        assertTrue(events[0] is WatchCompileEvent.Snapshot)
        assertEquals(WatchCompileEvent.Queue(null), events[1])
        assertEquals("Matching invoices", (events[3] as WatchCompileEvent.Entry).entry.text)
        assertEquals("active", (events[4] as WatchCompileEvent.Done).done.watchStatus)
    }

    @Test fun `a feed the gateway does not hold fails as not found`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(404))
        val source = WatchCompileEventSource(OkHttpClient(), server.url("/").toString(), "tok")

        try {
            withTimeout(5_000) { source.follow("w_9").toList() }
            fail("expected the feed to fail")
        } catch (error: GatewayException.NotFound) {
            // The page re-reads the transcript instead.
        }
    }
}
