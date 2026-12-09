// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.DirectAuditSessionsResponse
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PrivacyExchangeFeedPage
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.test.runTest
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
 * The four ledgers the unified Audit timeline reads, as old and new gateways send them. A newer
 * gateway's extra field or row kind must never fail a page, and an older gateway's missing field
 * reads as "this one does not say". All fixture data is invented.
 */
class AuditTimelineWireTest {
    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer().also { it.start() } }

    @After fun tearDown() = server.shutdown()

    private fun http() = GatewayHttp(OkHttpClient(), server.url("/"), "tok")

    @Test fun activity_page_skips_unknown_kinds_and_malformed_rows_and_keeps_its_cursor() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """
                {"items":[
                  {"id":"c1","at":300,"kind":"call","connection":{"grantId":"g1","externalAgent":{"displayName":"Maya's Claude","clientName":"claude-code","futureField":1}},
                   "method":"create_watch","outcome":"ok","subject":{"watchId":"w1"},"watch":{"watchId":"w1","condition":"Invoices from Studio Northstar","label":null},"webhookHost":null},
                  {"id":"f1","at":250,"kind":"future_kind","connection":{"grantId":null,"externalAgent":{"displayName":"x"}}},
                  {"id":"d1","at":200,"kind":"delivery","channel":"stream","connection":{"grantId":"g1","externalAgent":{"displayName":"Maya's Claude"}},
                   "deliveryKind":"event","status":"delivered","attempts":1,"settledAt":201,"lastError":null,"webhookHost":null,"watchId":"w1","firingId":"fr1","subscriptionId":"s1","watch":null},
                  {"id":"x1","at":"not a number","kind":"unsent"},
                  "not an object",
                  {"id":"o1","at":150,"kind":"decision","decision":"instructions_kept","watchId":"w1","watch":{"watchId":"w1","condition":"c","label":"Invoices"},"connection":{"grantId":"g1","externalAgent":{"displayName":"Maya's Claude"}}}
                ],"pageInfo":{"hasMore":true,"limit":50,"nextCursor":"cursor-2"}}
                """.trimIndent(),
            ),
        )

        val page = WatchesClient(http()).agentActivity(limit = 50, cursor = "cursor-1")

        assertEquals(listOf("c1", "d1", "o1"), page.items.map { it.id })
        assertEquals("claude-code", page.items[0].connection.externalAgent.clientName)
        assertEquals("stream", page.items[1].channel)
        assertEquals("instructions_kept", page.items[2].decision)
        assertEquals("cursor-2", page.nextCursor)
        assertEquals("/admin/watch/agents/activity?limit=50&cursor=cursor-1", server.takeRequest().path)
    }

    @Test fun a_last_page_has_no_cursor_even_when_one_is_sent() = runTest {
        server.enqueue(MockResponse().setBody("""{"items":[],"pageInfo":{"hasMore":false,"limit":50,"nextCursor":"stale"}}"""))
        assertNull(WatchesClient(http()).agentActivity().nextCursor)
    }

    @Test fun activity_route_missing_on_an_old_gateway_is_a_not_found() = runTest {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Not found"}"""))
        try {
            WatchesClient(http()).agentActivity()
            fail("expected 404")
        } catch (_: GatewayException.NotFound) {
        }
    }

    @Test fun every_watch_review_is_listed_without_a_status_filter() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"approvals":[{"id":"a1","status":"denied","resolvedBy":"owner","integration":{"displayName":"Atlas","clientName":"codex"}}],"stepUpRequired":true}""",
            ),
        )

        val page = AdminClient(http()).privacySubscriptionApprovals(status = null, limit = 50)

        assertEquals("/admin/privacy/subscription-approvals?limit=50", server.takeRequest().path)
        assertEquals("denied", page.approvals.single().status)
        assertEquals("codex", page.approvals.single().integration.clientName)
        assertEquals(true, page.stepUpRequired)
    }

    @Test fun an_old_gateways_approvals_carry_no_step_up_hint() = runTest {
        server.enqueue(MockResponse().setBody("""{"approvals":[]}"""))
        assertNull(AdminClient(http()).privacySubscriptionApprovals().stepUpRequired)
        assertEquals("/admin/privacy/subscription-approvals?status=pending&limit=50", server.takeRequest().path)
    }

    @Test fun exchanges_read_the_firing_link_and_drop_a_malformed_one() {
        val page = OmnesisJson.decodeFromString(
            PrivacyExchangeFeedPage.serializer(),
            """
            {"exchanges":[
              {"taskId":"t1","question":"What fired?","watchFiring":{"firingId":"fr1","subscriptionId":"s1","watchId":null,"later":true}},
              {"taskId":"t2","question":"Old link","watchFiring":"fr2"},
              {"taskId":"t3","question":"No link"}
            ]}
            """.trimIndent(),
        )
        assertEquals("fr1", page.exchanges[0].watchFiring?.firingId)
        assertEquals("s1", page.exchanges[0].watchFiring?.subscriptionId)
        assertNull(page.exchanges[1].watchFiring)
        assertNull(page.exchanges[2].watchFiring)
        assertNull(page.exchanges[2].externalAgent.clientName)
    }

    @Test fun direct_sessions_read_the_client_name_when_sent() {
        val sessions = OmnesisJson.decodeFromString(
            DirectAuditSessionsResponse.serializer(),
            """{"sessions":[{"id":"s1","clientName":"ChatGPT"},{"id":"s2"}]}""",
        ).sessions
        assertEquals("ChatGPT", sessions[0].clientName)
        assertNull(sessions[1].clientName)
    }

    @Test fun app_step_up_is_offered_only_when_the_gateway_speaks_it() {
        fun status(json: String) = OmnesisJson.decodeFromString(StatusSnapshot.serializer(), json)
        assertTrue(status("""{"capabilities":{"appStepUp":{"min":1,"max":1}}}""").appStepUp)
        assertFalse(status("""{"capabilities":{"appStepUp":{"min":2,"max":3}}}""").appStepUp)
        assertFalse(status("""{"capabilities":{}}""").appStepUp)
        assertFalse(status("""{}""").appStepUp)
    }

    @Test fun watch_approval_step_up_needs_the_guard_and_the_ceremony() {
        fun status(json: String) = OmnesisJson.decodeFromString(StatusSnapshot.serializer(), json)
        val range = """{"min":1,"max":1}"""
        assertTrue(status("""{"capabilities":{"appStepUp":$range,"watchApprovalStepUp":$range}}""").watchApprovalStepUp)
        assertFalse(status("""{"capabilities":{"appStepUp":$range}}""").watchApprovalStepUp)
        assertFalse(status("""{"capabilities":{"watchApprovalStepUp":$range}}""").watchApprovalStepUp)
        assertFalse(status("""{}""").watchApprovalStepUp)
    }
}
