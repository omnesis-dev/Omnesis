// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.http

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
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

/** The app step-up ceremony, against a scripted gateway. Mirrors the iOS `GatewayStepUpTests`. */
class GatewayStepUpTest {
    private lateinit var server: MockWebServer
    private lateinit var admin: AdminClient
    private val pages = mutableListOf<String>()

    @Before fun setUp() {
        server = MockWebServer().also { it.start() }
        admin = AdminClient(GatewayHttp(OkHttpClient(), server.url("/"), "admin-token"))
    }

    @After fun tearDown() = server.shutdown()

    private fun refusal(path: String = "/admin/privacy/subscription-approvals/approval-1/resolve") =
        MockResponse().setResponseCode(428).setBody(
            """{"error":"Confirm this action with your passkey on the gateway's own page first.",""" +
                """"code":"STEP_UP_REQUIRED","detail":{"method":"POST","path":"$path",""" +
                """"bodySha256":"${"a".repeat(64)}","options":"/admin/step-up/options","header":"X-Omnesis-Step-Up"}}""",
        )

    private fun opened(ceremony: String = "ceremony-1") = MockResponse().setBody(
        """{"ceremony":"$ceremony","expiresAt":1,"page":"https://gateway.example.com/portal/step-up#$ceremony"}""",
    )

    private fun collected(id: String = "step-up-1") = MockResponse().setBody("""{"stepUpId":"$id","expiresAt":2}""")

    private val returning: StepUpConfirm = { page, scheme ->
        pages += page
        "$scheme://done?ceremony=${page.substringAfter('#')}"
    }

    @Test fun a_gateway_that_never_asks_answers_the_first_request_and_shows_no_page() = runTest {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))

        admin.approvePrivacySubscription("approval-1", confirm = returning)

        assertEquals(1, server.requestCount)
        assertTrue(pages.isEmpty())
        assertNull(server.takeRequest().getHeader("X-Omnesis-Step-Up"))
    }

    @Test fun a_refused_approval_runs_the_ceremony_and_is_sent_again_with_the_step_up_id() = runTest {
        server.enqueue(refusal())
        server.enqueue(opened())
        server.enqueue(collected())
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))

        admin.approvePrivacySubscription("approval-1", confirmTask = true, confirm = returning)

        val first = server.takeRequest()
        val firstBody = first.body.readUtf8()
        val open = server.takeRequest()
        assertEquals("/admin/step-up/page", open.path)
        assertEquals("Bearer admin-token", open.getHeader("Authorization"))
        val target = Json.parseToJsonElement(open.body.readUtf8()).jsonObject
        // The ceremony names exactly the refused request, and nothing the gateway added to it.
        assertEquals(setOf("method", "path", "bodySha256"), target.keys)
        assertEquals("POST", target["method"]!!.jsonPrimitive.content)
        assertEquals(listOf("https://gateway.example.com/portal/step-up#ceremony-1"), pages)
        val result = server.takeRequest()
        assertEquals("/admin/step-up/page/result", result.path)
        assertEquals("""{"ceremony":"ceremony-1"}""", result.body.readUtf8())
        val retried = server.takeRequest()
        assertEquals(first.path, retried.path)
        assertEquals("step-up-1", retried.getHeader("X-Omnesis-Step-Up"))
        // The retry carries the same bytes the gateway hashed.
        assertEquals(firstBody, retried.body.readUtf8())
    }

    @Test fun a_spent_id_starts_the_confirmation_over_once_then_gives_up() = runTest {
        server.enqueue(refusal())
        server.enqueue(opened("ceremony-1"))
        server.enqueue(collected("step-up-1"))
        server.enqueue(refusal())
        server.enqueue(opened("ceremony-2"))
        server.enqueue(collected("step-up-2"))
        server.enqueue(refusal())

        try {
            admin.approvePrivacySubscription("approval-1", confirm = returning)
            fail("expected the third refusal")
        } catch (error: GatewayException.ServerError) {
            assertEquals(428, error.status)
            assertEquals("STEP_UP_REQUIRED", error.code)
        }
        assertEquals(2, pages.size)
        assertEquals(7, server.requestCount)
    }

    @Test fun closing_the_page_cancels_without_a_retry() = runTest {
        server.enqueue(refusal())
        server.enqueue(opened())

        val reason = stepUpFailure {
            admin.approvePrivacySubscription("approval-1") { _, _ ->
                throw GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED)
            }
        }

        assertEquals(GatewayStepUpException.Reason.CANCELLED, reason)
        assertEquals(2, server.requestCount)
    }

    @Test fun a_page_that_returns_before_the_passkey_confirmed_is_not_confirmed() = runTest {
        server.enqueue(refusal())
        server.enqueue(opened())
        server.enqueue(
            MockResponse().setResponseCode(409)
                .setBody("""{"error":"Your passkey hasn't confirmed this yet.","code":"STEP_UP_PENDING"}"""),
        )

        assertEquals(
            GatewayStepUpException.Reason.NOT_CONFIRMED,
            stepUpFailure { admin.approvePrivacySubscription("approval-1", confirm = returning) },
        )
    }

    @Test fun a_security_lock_makes_the_step_up_unavailable() = runTest {
        server.enqueue(refusal())
        server.enqueue(
            MockResponse().setResponseCode(403)
                .setBody("""{"error":"Security lock is on.","code":"STEP_UP_UNAVAILABLE"}"""),
        )

        assertEquals(
            GatewayStepUpException.Reason.UNAVAILABLE,
            stepUpFailure { admin.approvePrivacySubscription("approval-1", confirm = returning) },
        )
        assertTrue(pages.isEmpty())
    }

    @Test fun a_page_that_returns_to_another_ceremony_or_an_insecure_page_is_unexpected() = runTest {
        server.enqueue(refusal())
        server.enqueue(opened())
        assertEquals(
            GatewayStepUpException.Reason.UNEXPECTED,
            stepUpFailure {
                admin.approvePrivacySubscription("approval-1") { _, scheme -> "$scheme://done?ceremony=other" }
            },
        )

        server.enqueue(refusal())
        server.enqueue(MockResponse().setBody("""{"ceremony":"c","page":"http://gateway.example.com/portal/step-up#c"}"""))
        assertEquals(
            GatewayStepUpException.Reason.UNEXPECTED,
            stepUpFailure { admin.approvePrivacySubscription("approval-1", confirm = returning) },
        )
    }

    @Test fun without_a_confirmation_the_refusal_reaches_the_caller() = runTest {
        server.enqueue(refusal())

        try {
            admin.approvePrivacySubscription("approval-1")
            fail("expected the refusal")
        } catch (error: GatewayException.ServerError) {
            assertEquals(428, error.status)
            assertEquals("STEP_UP_REQUIRED", error.code)
        }
        assertEquals(1, server.requestCount)
    }

    @Test fun a_428_of_another_kind_is_not_a_step_up() = runTest {
        server.enqueue(MockResponse().setResponseCode(428).setBody("""{"error":"Precondition.","code":"OTHER"}"""))

        try {
            admin.approvePrivacySubscription("approval-1", confirm = returning)
            fail("expected the refusal")
        } catch (error: GatewayException.ServerError) {
            assertEquals("OTHER", error.code)
        }
        assertTrue(pages.isEmpty())
    }

    @Test fun deny_never_steps_up() = runTest {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))

        admin.denyPrivacySubscription("approval-1")

        val request = server.takeRequest()
        assertEquals("""{"decision":"deny"}""", request.body.readUtf8())
        assertNull(request.getHeader("X-Omnesis-Step-Up"))
    }

    @Test fun the_return_address_names_its_ceremony_only_when_it_is_the_gateway_pages() {
        assertEquals("abc", GatewayStepUp.ceremony("omnesis-step-up://done?ceremony=abc"))
        assertEquals("abc", GatewayStepUp.ceremony("OMNESIS-STEP-UP://done?ceremony=abc"))
        assertNull(GatewayStepUp.ceremony("omnesis-step-up://other?ceremony=abc"))
        assertNull(GatewayStepUp.ceremony("https://done?ceremony=abc"))
        assertNull(GatewayStepUp.ceremony("omnesis-step-up://done"))
        assertNull(GatewayStepUp.ceremony("not a url"))
    }

    private suspend fun stepUpFailure(block: suspend () -> Unit): GatewayStepUpException.Reason {
        try {
            block()
        } catch (error: GatewayStepUpException) {
            return error.reason
        }
        fail("expected a step-up failure")
        error("unreachable")
    }

    @Test fun only_an_approval_that_can_confirm_says_so() = runTest {
        repeat(3) { server.enqueue(MockResponse().setBody("""{"ok":true}""")) }

        admin.approvePrivacySubscription("approval-1", confirm = returning)
        admin.approvePrivacySubscription("approval-1")
        admin.denyPrivacySubscription("approval-1")

        val headers = List(3) { server.takeRequest().getHeader("X-Omnesis-App-Step-Up") }
        assertEquals(listOf("1", null, null), headers)
    }

    @Test fun the_list_says_whether_approving_asks_only_when_the_app_asked() = runTest {
        val body = """{"approvals":[],"totalCount":0,"stepUpRequired":true}"""
        repeat(2) { server.enqueue(MockResponse().setBody(body)) }

        assertEquals(true, admin.privacySubscriptionApprovals(appStepUp = true).stepUpRequired)
        admin.privacySubscriptionApprovals()

        assertEquals("1", server.takeRequest().getHeader("X-Omnesis-App-Step-Up"))
        assertNull(server.takeRequest().getHeader("X-Omnesis-App-Step-Up"))
    }

    @Test fun a_request_reads_its_passkey_label_only_from_a_gateway_that_guards_approvals() = runTest {
        val detail = """{"approval":{"id":"approval-example","subscriptionId":"subscription-example","workflowHandle":"workflow-example","integration":{"displayName":"OpenClaw","source":"token"},"status":"pending","interpretedCondition":{"summary":"A fictional update requests a decision","pushDetail":"existence"},"interpretation":{"summary":"A fictional update requests a decision","pushDetail":"existence"},"workflowId":"workflow-example","integrationDeviceId":"integration-device-example","integrationDevice":{"id":"integration-device-example","name":"Fictional OpenClaw integration","kind":"agent"},"workflow":{"id":"workflow-example","name":"Fictional workflow","purpose":"Review invented project updates"},"revisionId":"revision-example","revision":1,"createdAt":100,"expiresAt":200,"resolvedAt":null,"condition":{"kind":"natural-language","description":"A fictional condition"},"reaction":{"kind":"agent-workflow","instruction":"Prepare an invented checklist."},"categories":["documents"],"policyRevision":"policy-example"}}"""
        server.enqueue(MockResponse().setBody(detail))
        assertNull(admin.privacySubscriptionApproval("approval-example").stepUpRequired)
        assertEquals(1, server.requestCount)

        server.enqueue(MockResponse().setBody(detail))
        server.enqueue(MockResponse().setBody("""{"approvals":[],"totalCount":0,"stepUpRequired":true}"""))
        assertEquals(true, admin.privacySubscriptionApproval("approval-example", appStepUp = true).stepUpRequired)
        server.takeRequest()
        server.takeRequest()
        assertEquals("1", server.takeRequest().getHeader("X-Omnesis-App-Step-Up"))
    }
}
