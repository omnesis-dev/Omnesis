// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUpException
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
 * Confirming or removing, from the phone, a Claude task an agent supplied as its watch's
 * destination once the watch request is settled. All fixture data is invented.
 */
class WatchTaskClientTest {
    private lateinit var server: MockWebServer
    private val pages = mutableListOf<String>()
    private val confirmPath = "/admin/watch/watches/w-northstar/hook/confirm"
    private val hookPath = "/admin/watch/watches/w-northstar/hook"
    private val confirmed = """{"hook":{"id":"hook-1","format":"claude_task","awaitingOwner":false}}"""

    @Before fun setUp() {
        server = MockWebServer().also { it.start() }
    }

    @After fun tearDown() = server.shutdown()

    private fun client() = WatchesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    private val returning: StepUpConfirm = { page, scheme ->
        pages += page
        "$scheme://done?ceremony=${page.substringAfter('#')}"
    }

    private fun stepUpRequired() = MockResponse().setResponseCode(428).setBody(
        """{"error":"Confirm it's you","code":"STEP_UP_REQUIRED","detail":{"method":"POST",""" +
            """"path":"$confirmPath","bodySha256":"${"a".repeat(64)}"}}""",
    )

    @Test fun `the app answers a waiting task only where the gateway says it takes the answer`() {
        fun status(json: String) = OmnesisJson.decodeFromString(StatusSnapshot.serializer(), json)
        assertTrue(status("""{"capabilities":{"watchTaskConfirm":{"min":1,"max":1}}}""").watchTaskConfirm)
        assertFalse(status("""{"capabilities":{"watchTaskConfirm":{"min":2,"max":2}}}""").watchTaskConfirm)
        assertFalse(status("""{"capabilities":{"watchInstructionsDecide":{"min":1,"max":1}}}""").watchTaskConfirm)
    }

    @Test fun `confirming keeps the agent's connection and says this app confirms`() = runTest {
        server.enqueue(MockResponse().setBody(confirmed))

        client().confirmTask("w-northstar", returning)

        val request = server.takeRequest()
        assertEquals(confirmPath, request.path)
        assertEquals("POST", request.method)
        assertEquals("Bearer tok", request.getHeader("Authorization"))
        assertEquals("1", request.getHeader("X-Omnesis-App-Step-Up"))
        assertEquals("{}", request.body.readUtf8())
        assertTrue(pages.isEmpty())
    }

    @Test fun `confirming can name another connection`() = runTest {
        server.enqueue(MockResponse().setBody(confirmed))

        client().confirmTask("w-northstar", returning, askGrantId = "grant-studio-example")

        val body = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(setOf("askGrantId"), body.keys)
        assertEquals("grant-studio-example", body["askGrantId"]!!.jsonPrimitive.content)
    }

    @Test fun `confirming runs the passkey step-up and sends the confirmation again`() = runTest {
        server.enqueue(stepUpRequired())
        server.enqueue(
            MockResponse().setBody(
                """{"ceremony":"ceremony-1","expiresAt":1,"page":"https://gateway.example.com/portal/step-up#ceremony-1"}""",
            ),
        )
        server.enqueue(MockResponse().setBody("""{"stepUpId":"step-up-1","expiresAt":2}"""))
        server.enqueue(MockResponse().setBody(confirmed))

        client().confirmTask("w-northstar", returning)

        assertEquals("1", server.takeRequest().getHeader("X-Omnesis-App-Step-Up"))
        assertEquals("/admin/step-up/page", server.takeRequest().path)
        assertEquals("/admin/step-up/page/result", server.takeRequest().path)
        val retried = server.takeRequest()
        assertEquals(confirmPath, retried.path)
        assertEquals("step-up-1", retried.getHeader("X-Omnesis-Step-Up"))
        assertEquals("{}", retried.body.readUtf8())
        assertEquals(1, pages.size)
    }

    @Test fun `a security lock makes the passkey step-up unavailable`() = runTest {
        server.enqueue(stepUpRequired())
        server.enqueue(
            MockResponse().setResponseCode(403)
                .setBody("""{"error":"Security lock is on.","code":"STEP_UP_UNAVAILABLE"}"""),
        )

        try {
            client().confirmTask("w-northstar", returning)
            fail("expected the step-up to fail")
        } catch (error: GatewayStepUpException) {
            assertEquals(GatewayStepUpException.Reason.UNAVAILABLE, error.reason)
        }
        assertTrue(pages.isEmpty())
    }

    @Test fun `a gateway that confirms only in its portal refuses with a plain 403`() = runTest {
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"portal session required"}"""))

        try {
            client().confirmTask("w-northstar", returning)
            fail("expected the refusal")
        } catch (error: GatewayException.Forbidden) {
            assertNull(error.code)
        }
    }

    @Test fun `confirming a task that no longer waits is a 404`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(404)
                .setBody("""{"error":"This watch has no Claude task waiting to be confirmed."}"""),
        )

        try {
            client().confirmTask("w-northstar", returning)
            fail("expected the 404")
        } catch (_: GatewayException.NotFound) {
        }
    }

    @Test fun `removing deletes the hook and never asks for a passkey`() = runTest {
        server.enqueue(MockResponse().setBody("""{"removed":true}"""))

        client().removeTask("w-northstar")

        val request = server.takeRequest()
        assertEquals(hookPath, request.path)
        assertEquals("DELETE", request.method)
        assertNull(request.getHeader("X-Omnesis-App-Step-Up"))
        assertEquals(1, server.requestCount)
    }

    @Test fun `removing names the waiting task the owner saw`() = runTest {
        server.enqueue(MockResponse().setBody("""{"removed":true}"""))

        client().removeTask("w-northstar", awaitingHookId = "whook_a/b")

        val request = server.takeRequest()
        assertEquals("$hookPath?awaitingHookId=whook_a%2Fb", request.path)
        assertEquals("DELETE", request.method)
    }

    @Test fun `removing a task confirmed meanwhile is a 409 that names why`() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(409)
                .setBody("""{"code":"TASK_NOT_AWAITING","error":"This task no longer waits for you."}"""),
        )

        try {
            client().removeTask("w-northstar", awaitingHookId = "whook_a")
            fail("expected the 409")
        } catch (error: GatewayException.ServerError) {
            assertEquals(409, error.status)
            assertEquals("TASK_NOT_AWAITING", error.code)
        }
    }

    @Test fun `removing a hook that is gone is a 404`() = runTest {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"This watch has no hook."}"""))

        try {
            client().removeTask("w-northstar")
            fail("expected the 404")
        } catch (_: GatewayException.NotFound) {
        }
    }

    @Test fun `a watch id is sent as one path segment`() = runTest {
        server.enqueue(MockResponse().setBody("""{"removed":true}"""))

        client().removeTask("w/odd id")

        assertEquals("/admin/watch/watches/w%2Fodd%20id/hook", server.takeRequest().path)
    }

    @Test fun only_the_exact_waiting_agent_task_can_choose_an_ask_connection() = runTest {
        server.enqueue(MockResponse().setBody(
            """{"hook":{"id":"hook-1","watchId":"w-northstar","format":"claude_task","triggerId":"trigger-1",
                "suppliedBy":"agent","awaitingOwner":true,"askGrantId":"g1"},
                "askConnections":[{"grantId":"g1","name":"Planner"},{"grantId":"g2","name":"Reader"}]}""",
        ))
        val result = client().hook("w-northstar")
        assertEquals(hookPath, server.takeRequest().path)
        assertEquals("Planner", result.pendingTask("w-northstar")?.askConnectionName)
        assertNull(result.pendingTask("other"))
        val task = checkNotNull(result.hook)
        assertNull(result.copy(hook = task.copy(awaitingOwner = false)).pendingTask("w-northstar"))
        assertNull(result.copy(hook = task.copy(format = "signed")).pendingTask("w-northstar"))
        assertNull(result.copy(hook = task.copy(suppliedBy = "owner")).pendingTask("w-northstar"))
        val admin = AdminClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))
        server.enqueue(MockResponse().setBody("{}"))
        admin.approvePrivacySubscription("a", confirmTask = true, askGrantId = "g2")
        val body = Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals("g2", body.getValue("confirmTask").jsonObject.getValue("askGrantId").jsonPrimitive.content)
        server.enqueue(MockResponse().setBody("{}"))
        admin.approvePrivacySubscription("legacy", askGrantId = "g2")
        assertFalse("confirmTask" in Json.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject)
    }

    @Test fun older_gateways_omit_standalone_tasks_and_audit_filters_encode_watch_ids() = runTest {
        server.enqueue(MockResponse().setBody("""{"total":1,"instructionChanges":1}"""))
        assertEquals(0, client().pendingDecisions().taskConfirmations)
        server.takeRequest()
        server.enqueue(MockResponse().setBody("""{"total":1,"taskConfirmations":1,"watchIds":["w"]}"""))
        assertEquals(1, client().pendingDecisions().taskConfirmations)
        server.takeRequest()
        server.enqueue(MockResponse().setBody("""{"items":[]}"""))
        client().agentActivity(cursor = "older", watchId = "one & two")
        val url = checkNotNull(server.takeRequest().requestUrl)
        assertEquals("older", url.queryParameter("cursor"))
        assertEquals("one & two", url.queryParameter("watchId"))
    }
}
