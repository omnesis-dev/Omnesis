// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PrivacyWatchInstructions
import dev.omnesis.android.transport.dto.PrivacyWatchPrefer
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.dto.WatchInstructionsDecision
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.StepUpConfirm
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * Deciding, from the phone, a change an agent asked for to what its watch does when it fires.
 * Mirrors the iOS `WatchInstructionChangeTests`. All fixture data is invented.
 */
class WatchInstructionsClientTest {
    private lateinit var server: MockWebServer
    private val pages = mutableListOf<String>()
    private val decidePath = "/admin/watch/watches/w-invoice/instructions/decide"

    @Before fun setUp() {
        server = MockWebServer().also { it.start() }
    }

    @After fun tearDown() = server.shutdown()

    private fun client() = WatchesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    private val waiting = """
        {"instructions":"Remind me two days before it is due.","prefer":"same_conversation",
         "change":{"id":"change-1","instructions":"File it under Bills.","prefer":"fresh_run",
                   "requestedAt":"2026-03-02T09:15:00.000Z"}}
    """.trimIndent()

    private val settled = """{"instructions":"File it under Bills.","prefer":"fresh_run","change":null}"""

    private val returning: StepUpConfirm = { page, scheme ->
        pages += page
        "$scheme://done?ceremony=${page.substringAfter('#')}"
    }

    @Test fun `the app decides only where the gateway says it takes an app's decision`() {
        fun status(json: String) = OmnesisJson.decodeFromString(StatusSnapshot.serializer(), json)
        assertTrue(status("""{"capabilities":{"watchInstructionsDecide":{"min":1,"max":1}}}""").watchInstructionsDecide)
        assertFalse(status("""{"capabilities":{"watchInstructionsDecide":{"min":2,"max":2}}}""").watchInstructionsDecide)
        assertFalse(status("""{"capabilities":{}}""").watchInstructionsDecide)
    }

    @Test fun `reads the current and the proposed instructions`() = runTest {
        server.enqueue(MockResponse().setBody(waiting))

        val state = client().instructions("w-invoice")

        val request = server.takeRequest()
        assertEquals("/admin/watch/watches/w-invoice/instructions", request.path)
        assertEquals("1", request.getHeader("X-Omnesis-App-Step-Up"))
        assertFalse(state.change!!.stepUpRequired)
        assertEquals(
            PrivacyWatchInstructions("Remind me two days before it is due.", PrivacyWatchPrefer.SAME_CONVERSATION),
            state.current,
        )
        assertEquals("change-1", state.change?.id)
        assertEquals(PrivacyWatchInstructions("File it under Bills.", PrivacyWatchPrefer.FRESH_RUN), state.change?.proposed)
        assertEquals("2026-03-02T09:15:00.000Z", state.change?.requestedAt)
    }

    @Test fun `the change says whether approving asks for the passkey`() = runTest {
        server.enqueue(MockResponse().setBody(waiting.replace("\"id\":\"change-1\",", "\"id\":\"change-1\",\"stepUpRequired\":true,")))
        server.enqueue(MockResponse().setBody(waiting.replace("\"id\":\"change-1\",", "\"id\":\"change-1\",\"stepUpRequired\":\"yes\",")))

        assertTrue(client().instructions("w-invoice").change!!.stepUpRequired)
        assertFalse(client().instructions("w-invoice").change!!.stepUpRequired)
    }

    @Test fun `a change that removes the instructions, and one without an id, read correctly`() = runTest {
        server.enqueue(MockResponse().setBody("""{"instructions":null,"change":{"id":"c","instructions":"  "}}"""))
        server.enqueue(MockResponse().setBody("""{"instructions":"x","change":{"instructions":"y"}}"""))

        val removal = client().instructions("w")
        val undecidable = client().instructions("w")

        assertNull(removal.current)
        assertEquals("c", removal.change?.id)
        assertNull(removal.change?.proposed)
        assertNull(undecidable.change)
    }

    @Test fun `the listing marks a waiting change and tolerates one it cannot read`() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {"watches":[
                  {"id":"w-1","name":"a","status":"active","instructionsChange":{"id":"change-1","requestedAt":"t"}},
                  {"id":"w-2","name":"b","status":"active","instructionsChange":7},
                  {"id":"w-3","name":"c","status":"active"}
                ]}
                """.trimIndent(),
            ),
        )

        val watches = client().list()

        assertEquals(listOf("change-1", null, null), watches.map { it.instructionsChange?.id })
    }

    @Test fun `pending decisions read a missing count as zero`() = runTest {
        server.enqueue(MockResponse().setBody("""{"total":2}"""))

        val pending = client().pendingDecisions()

        assertEquals("/admin/watch/pending-decisions", server.takeRequest().path)
        assertEquals(0, pending.instructionChanges)
    }

    @Test fun `keeping names the change and never asks for a passkey`() = runTest {
        server.enqueue(MockResponse().setBody(settled))

        val state = client().decideInstructions("w-invoice", "change-1", WatchInstructionsDecision.KEEP, returning)

        val request = server.takeRequest()
        assertEquals(decidePath, request.path)
        assertEquals("POST", request.method)
        assertNull(request.getHeader("X-Omnesis-App-Step-Up"))
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("change-1", body["changeId"]!!.jsonPrimitive.content)
        assertEquals("keep", body["decision"]!!.jsonPrimitive.content)
        assertNull(state.change)
        assertTrue(pages.isEmpty())
    }

    @Test fun `approving confirms the passkey and sends the decision again`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(428).setBody(
                """{"error":"Confirm it's you","code":"STEP_UP_REQUIRED","detail":{"method":"POST",""" +
                    """"path":"$decidePath","bodySha256":"${"a".repeat(64)}"}}""",
            ),
        )
        server.enqueue(
            MockResponse().setBody(
                """{"ceremony":"ceremony-1","expiresAt":1,"page":"https://gateway.example.com/portal/step-up#ceremony-1"}""",
            ),
        )
        server.enqueue(MockResponse().setBody("""{"stepUpId":"step-up-1","expiresAt":2}"""))
        server.enqueue(MockResponse().setBody(settled))

        val state = client().decideInstructions("w-invoice", "change-1", WatchInstructionsDecision.APPROVE, returning)

        val first = server.takeRequest()
        assertEquals("1", first.getHeader("X-Omnesis-App-Step-Up"))
        assertEquals("/admin/step-up/page", server.takeRequest().path)
        assertEquals("/admin/step-up/page/result", server.takeRequest().path)
        val retried = server.takeRequest()
        assertEquals(decidePath, retried.path)
        assertEquals("step-up-1", retried.getHeader("X-Omnesis-Step-Up"))
        assertEquals(1, pages.size)
        assertNull(state.change)
    }

    @Test fun `an approval the gateway takes without a passkey still says this app confirms`() = runTest {
        server.enqueue(MockResponse().setBody(settled))

        client().decideInstructions("w-invoice", "change-1", WatchInstructionsDecision.APPROVE, returning)

        assertEquals("1", server.takeRequest().getHeader("X-Omnesis-App-Step-Up"))
        assertEquals(1, server.requestCount)
        assertTrue(pages.isEmpty())
    }

    @Test fun `a gateway that decides only in its portal refuses with a plain 403`() = runTest {
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"portal session required"}"""))

        try {
            client().decideInstructions("w-invoice", "change-1", WatchInstructionsDecision.KEEP, returning)
            fail("expected the refusal")
        } catch (error: GatewayException.Forbidden) {
            assertNull(error.code)
        }
    }
}
