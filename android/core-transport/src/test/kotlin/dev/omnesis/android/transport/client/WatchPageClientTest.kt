// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.dto.WatchDrift
import dev.omnesis.android.transport.dto.WatchDriftEntry
import dev.omnesis.android.transport.dto.WatchHookDestination
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUp
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Managing one watch: what each action sends, and how the page is read from gateways that say
 * more or less than this build knows. All fixture data is invented.
 */
class WatchPageClientTest {
    private lateinit var server: MockWebServer
    private val root = "/admin/watch/watches/w1"

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun client() = WatchesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    private fun answer(vararg bodies: String) = bodies.forEach { server.enqueue(MockResponse().setBody(it)) }

    private fun sent(): String = server.takeRequest().let { "${it.method} ${it.path}" }

    private suspend fun page(json: String): WatchPage {
        answer("""{"watch":$json}""")
        return client().page("w1")
    }

    @Test fun `a full gateway fills the page`() = runTest {
        val watch = page(
            """
            {"id":"w1","name":"invoice-due","status":"paused","addedAt":"2030-01-02T10:00:00.000Z","pausedBy":"agent",
             "stoppedCause":null,"compileRunId":"run-1","dsl":{"name":"invoice-due"},
             "disclosure":{"authoredBy":"integration","subscriptionId":"s","status":"active","integrationName":"Assistant",
               "externalAgent":{"displayName":"Studio assistant"},
               "approval":{"status":"approved","resolvedBy":"policy","createdAt":1900000000000,"resolvedAt":1900000001000}},
             "delivery":{"route":{"kind":"webhook","host":"agent.example.com","suspended":true},
               "firings":[{"state":"handled","firingId":"f1"},{"nothing":true}],
               "firingEstimate":{"perDay":2.3,"basis":"firings","unavailableRevisions":1,"shortWindowDays":0.5}},
             "drift":{"reason":"surface-moved","changedEntries":[{"kind":"source","target":"mail"},{"kind":"x"},
               {"kind":"source","name":"Example Calendar","added":["attachment",3],"label":"gateway words"}]}}
            """,
        )
        assertEquals("policy", watch.approval?.resolvedBy)
        assertEquals("Studio assistant", watch.externalAgent?.displayName)
        assertEquals("s", watch.disclosure?.subscriptionId)
        assertTrue(watch.delivery?.route?.suspended == true && watch.delivery?.route?.testable == true)
        assertEquals(listOf("f1"), watch.delivery?.firings?.map { it.firingId })
        assertEquals(
            WatchDrift(
                validates = true,
                changedEntries = listOf(
                    WatchDriftEntry("mail", kind = "source"),
                    WatchDriftEntry("gateway words", kind = "source", name = "Example Calendar", added = listOf("attachment")),
                ),
            ),
            watch.drift,
        )
        assertTrue(watch.drift?.needsReview == true)
        assertTrue(watch.delivery?.firingEstimate?.incomplete == true)
        assertNotNull(watch.addedAt)
        assertNotNull(watch.definition)
    }

    @Test fun `a gateway that says almost nothing still gives a page`() = runTest {
        val watch = page("""{"id":"w1","status":"active","delivery":"agent-wake","drift":7,"addedAt":1900000000000,"disclosure":null}""")
        assertNull(watch.delivery)
        assertNull(watch.drift)
        assertNull(watch.disclosure)
        assertNull(watch.definition)
        assertEquals(1_900_000_000_000, watch.addedAt)
    }

    @Test fun `each action reaches its route`() = runTest {
        answer(
            """{"watch":{"id":"w1","status":"paused","pausedBy":"owner"}}""",
            """{"watch":{"id":"w1","status":"active"}}""",
            "{}",
            """{"restamped":[{"id":"a","resumed":true},{"id":"b","resumed":false}],"refused":[{"id":"c"}]}""",
            """{"test":{"route":{"kind":"webhook"},"results":[{"host":"a.example.com","delivered":false,"failure":"timeout"},{}]}}""",
        )
        server.enqueue(MockResponse().setResponseCode(204))
        val api = client()
        assertEquals("owner", api.setPaused("w1", true).pausedBy)
        api.setPaused("w1", false)
        api.restamp("w1")
        val report = api.restampAll()
        assertEquals(listOf(2, 1, 1), listOf(report.restamped, report.resumed, report.refused))
        val test = api.testRoute("w1")
        assertEquals(listOf("timeout"), test.results.map { it.failure })
        api.remove("w1")
        assertEquals(
            listOf(
                "POST $root/pause", "POST $root/resume", "POST $root/restamp", "POST /admin/watch/restamp",
                "POST $root/route-test", "DELETE $root",
            ),
            List(6) { sent() },
        )
    }

    @Test fun `saving a hook and rotating its secret say this app confirms`() = runTest {
        val hook = """{"id":"h","format":"signed","host":"hooks.example.com","lastDeliveryAt":1900000000000}"""
        answer(
            """{"hook":$hook,"secret":"whsec_example"}""",
            """{"hook":$hook,"secret":"whsec_second"}""",
            """{"result":{"delivered":false,"status":500,"failure":null}}""",
        )
        val task = WatchHookDestination.ClaudeTask("https://api.example.com/fire", "example-token", askGrantId = null)
        assertFalse("example-token" in task.toString())
        val saved = client().saveHook("w1", task) { _, _ -> error("no confirmation was asked for") }
        assertEquals("whsec_example", saved.secret)
        assertFalse("whsec_example" in saved.toString())
        assertEquals(1_900_000_000_000, saved.hook.lastDeliveryAt)
        assertEquals("whsec_second", client().rotateHookSecret("w1") { _, _ -> error("not asked") }.secret)
        assertEquals(500, client().testHook("w1").status)

        val put = server.takeRequest()
        val body = OmnesisJson.parseToJsonElement(put.body.readUtf8()).jsonObject
        assertEquals("claude_task", body["format"]?.jsonPrimitive?.content)
        assertEquals("example-token", body["token"]?.jsonPrimitive?.content)
        assertNull(body["askGrantId"])
        val rotate = server.takeRequest()
        assertEquals("POST $root/hook/rotate", "${rotate.method} ${rotate.path}")
        GatewayStepUp.APP_HEADERS.forEach { (name, value) ->
            assertEquals(value, put.getHeader(name))
            assertEquals(value, rotate.getHeader(name))
        }
    }

    @Test fun `one firing is read with its delivery and its questions`() = runTest {
        answer(
            """
            {"firing":{"id":"f","subscriptionId":"s","seq":9,
              "connectionDelivery":{"state":"gave_up","gaveUpAt":1900000000000,"route":"stream","streamOpen":true},
              "delivery":{"status":"delivered","attempts":2},
              "answerTasks":[{"taskId":"t","status":"released","question":"Which?"},{"status":"x"}]}}
            """,
        )
        val firing = client().firing("s", "f")
        assertEquals("GET /admin/privacy/subscriptions/s/firings/f", sent())
        assertEquals("gave_up", firing.connection?.receipt?.state)
        assertTrue(firing.connection?.streamOpen == true)
        assertEquals(listOf("t"), firing.answerTasks.map { it.taskId })
        assertEquals("delivered", firing.outbox?.receipt?.state)
    }

    @Test fun `a ledger firing carries its items and what the app did with it`() = runTest {
        answer(
            """
            {"watchId":"w1","name":"n","firings":[{"seq":4,"firedAt":"2030-01-02T10:00:00.000Z","forced":true,
              "items":[{"id":"m","docId":"d","excerpt":"Hello"},{"broken":1}],
              "delivery":{"kind":"agent-wake","delivered":1,"received":{"state":"delivered","receivedAt":1900000000000}}},
              {"seq":3,"firedAt":"2030-01-01T10:00:00.000Z","items":null,"delivery":{"kind":"agent-wake","delivered":1,"received":null}}]}
            """,
        )
        val (first, second) = client().firings("w1").firings
        assertTrue(first.forced)
        assertEquals(listOf("m"), first.items.map { it.id })
        assertEquals(1_900_000_000_000, first.delivery?.received?.deliveredAt)
        assertTrue(second.items.isEmpty())
        assertNull(second.delivery?.received)
    }

    @Test fun `a stored transcript joins one message's streamed pieces`() = runTest {
        answer(
            """
            {"transcript":{"events":[
              {"type":"agent.user.message","payload":{"text":"Watch invoices"}},
              {"type":"agent.text.delta","payload":{"messageId":"1","delta":"Look"}},
              {"type":"agent.text.delta","payload":{"messageId":"1","delta":"ing"}},
              {"type":"agent.tool.start","payload":{"toolCallId":"c","tool":"probe","argsSummary":"mail"}},
              {"type":"agent.tool.result","payload":{"toolCallId":"c","result":"3 found"}},
              {"type":"agent.user.message","payload":{"text":"Not valid yet"}},
              {"type":"something.new","payload":{}}]}}
            """,
            """{"compile":{"status":"failed","failureCode":"refused","refusals":[{"sentence":"No such source."}]},
                "transcripts":[{"fileName":"attempt-1.json","attempt":1}]}""",
        )
        val entries = client().compileTranscript("run-1", "attempt-1.json")
        assertEquals(listOf("request", "reply", "tool_call", "tool_result", "feedback"), entries.map { it.kind })
        assertEquals(listOf("Watch invoices", "Looking", "probe mail", "probe: 3 found", "Not valid yet"), entries.map { it.text })
        val record = client().compileRecord("run-1")
        assertEquals(listOf("No such source."), record.refusals)
        assertEquals(listOf("attempt-1.json"), record.attempts.map { it.fileName })
    }

    @Test fun `status says what the owner may do, and an older gateway says nothing`() {
        fun status(json: String) = OmnesisJson.decodeFromString(StatusSnapshot.serializer(), json)
        val silent = status("""{"documents":{"total":0,"bySource":{}}}""")
        assertFalse(silent.watchOwnerPause)
        assertNull(silent.watchCompiler)
        val told = status(
            """{"documents":{"total":0,"bySource":{}},"capabilities":{"watchOwnerPause":{"min":1,"max":1}},"watchCompiler":{"modelAssigned":false}}""",
        )
        assertTrue(told.watchOwnerPause)
        assertEquals(false, told.watchCompiler?.modelAssigned)
    }
}
