// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.AccessLevelTarget
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.StepUpConfirm
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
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

/** The owner's decisions about connections, integrations and agent hosts, as they go on the wire. */
class AccessConnectionsClientTest {
    private lateinit var server: MockWebServer
    private lateinit var admin: AdminClient
    private val connections get() = admin.connections

    @Before fun setUp() {
        server = MockWebServer().also { it.start() }
        admin = AdminClient(GatewayHttp(OkHttpClient(), server.url("/"), "admin-token"))
    }

    @After fun tearDown() = server.shutdown()

    private fun answer(body: String = "{}", status: Int = 200) = server.enqueue(MockResponse().setResponseCode(status).setBody(body))

    private fun assertSent(line: String, body: String? = null) {
        val request = server.takeRequest()
        assertEquals(line, "${request.method} ${request.path}")
        val sent = request.body.readUtf8()
        assertEquals(body?.let<String, JsonElement>(Json::parseToJsonElement), sent.takeIf { it.isNotEmpty() }?.let(Json::parseToJsonElement))
    }

    @Test fun removing_a_connection_reports_whether_it_was_there() = runTest {
        answer("""{"revoked":true}"""); answer("""{"revoked":false}""")
        assertTrue(connections.remove("principal-1"))
        assertFalse(connections.remove("principal-1"))
        assertSent("POST /portal/api/access/revoke", """{"kind":"principal","id":"principal-1"}""")
    }

    @Test fun renaming_keeps_the_connection() = runTest {
        answer()
        connections.rename("p1", "Desk")
        assertSent("PATCH /admin/access/principals/p1", """{"name":"Desk"}""")
    }

    @Test fun moving_a_connection_names_one_level_and_the_access_it_read() = runTest {
        answer(); answer()
        connections.move("p/1", AccessLevelTarget.Existing("level-1", 4), 7)
        connections.move("p/1", AccessLevelTarget.New("Desk"), 7)
        assertSent("PUT /admin/access/connections/p%2F1/level", """{"levelId":"level-1","expectedLevelRevision":4,"expectedGrantRevision":7}""")
        assertSent("PUT /admin/access/connections/p%2F1/level", """{"newLevel":{"name":"Desk"},"expectedGrantRevision":7}""")
    }

    @Test fun no_level_is_written_as_null() = runTest {
        answer(); answer()
        connections.setIntegrationLevel("device-1", null, null)
        connections.setHostAgent("p1", "maya@example.com", "instance:planner", null, null)
        assertSent("PUT /admin/access/devices/device-1/level", """{"levelId":null}""")
        assertSent("PUT /admin/access/connections/p1/host-agents", """{"person":"maya@example.com","agent":"instance:planner","levelId":null}""")
    }

    @Test fun host_routes_encode_their_queries() = runTest {
        repeat(3) { answer() }
        connections.clearHostDefault("p1", "maya+work@example.com")
        connections.removeHostAgent("a1", acceptingDefault = false, confirm = null)
        connections.removeHostAgent("a1", acceptingDefault = true, confirm = null)
        val cleared = server.takeRequest()
        assertEquals("maya+work@example.com", cleared.requestUrl?.queryParameter("person"))
        assertSent("DELETE /admin/access/host-agents/a1")
        assertSent("DELETE /admin/access/host-agents/a1?fallback=default")
    }

    @Test fun a_hook_answers_its_secret_once_and_may_be_absent() = runTest {
        answer("""{"hook":null}""")
        answer("""{"hook":{"url":"https://agents.example.com/hook","host":"agents.example.com","state":"new"},"secret":"whsec_example"}""")
        answer("""{"result":{"delivered":false,"host":"agents.example.com","status":503}}""")
        assertNull(connections.hook("p1"))
        val saved = connections.setHook("p1", "https://agents.example.com/hook", null)
        assertEquals("whsec_example", saved.secret)
        assertFalse("whsec_example" in saved.toString())
        assertEquals(503, connections.testHook("p1").status)
        assertSent("GET /admin/access/connections/p1/hook")
        assertSent("PUT /admin/access/connections/p1/hook", """{"url":"https://agents.example.com/hook"}""")
        assertSent("POST /admin/access/connections/p1/hook/test", "{}")
    }

    @Test fun a_change_that_needs_the_passkey_is_confirmed_and_sent_again() = runTest {
        val path = "/admin/access/connections/p1/host-identity"
        answer("""{"error":"confirm","code":"STEP_UP_REQUIRED","detail":{"method":"DELETE","path":"$path","bodySha256":"${"a".repeat(64)}"}}""", 428)
        answer("""{"ceremony":"one","expiresAt":1,"page":"https://gateway.example.com/portal/step-up#one"}""")
        answer("""{"stepUpId":"step-up-1","expiresAt":2}""")
        answer()
        val confirm: StepUpConfirm = { page, scheme -> "$scheme://done?ceremony=${page.substringAfter('#')}" }
        connections.unbindHost("p1", confirm)
        assertSent("DELETE $path")
        repeat(2) { server.takeRequest() }
        val retried = server.takeRequest()
        assertEquals("DELETE $path", "${retried.method} ${retried.path}")
        assertEquals("step-up-1", retried.getHeader("X-Omnesis-Step-Up"))
    }

    /** A gateway from before agent hosts, and one with neither addresses nor sign-in dates, still read. */
    @Test fun an_older_gateway_is_read_without_the_new_fields() = runTest {
        answer("""{"error":"not found"}""", 404)
        answer(
            """{"principals":[{"id":"p1","name":"Desk","kind":"interactive","grants":[{"id":"g1","name":"Desk","revision":1,"rules":[],""" +
                """"credentials":[{"id":"c1","label":"Desk","status":"active"}]}]}],"sources":[],"policyFamilies":[],"oauth":{"unexpected":1}}""",
        )
        try {
            connections.hostIdentity()
            fail("There are no agent hosts here")
        } catch (_: GatewayException.NotFound) {
        }
        val overview = admin.accessOverview()
        assertNull(overview.oauth)
        assertNull(overview.principals.single().grants.single().credentials.single().createdAt)
    }

    @Test fun an_overview_carries_its_addresses_with_values_a_newer_gateway_added() = runTest {
        answer(
            """{"principals":[],"sources":[],"policyFamilies":[],"oauth":{"resource":"https://omnesis.example.com/mcp","loopbackOnly":false,""" +
                """"resources":[{"resource":"https://omnesis.example.com/mcp","tailscaleHost":"later-kind"}],""" +
                """"thisComputer":{"state":"a-later-state"},"homeNetwork":{"allowed":false,"resources":[]}}}""",
        )
        val oauth = admin.accessOverview().oauth!!
        assertEquals("https://omnesis.example.com/mcp", oauth.authorized.single().resource)
        assertEquals(false, oauth.homeNetwork?.allowed)
        assertEquals("a-later-state", oauth.thisComputer?.state)
    }

    @Test fun an_address_says_whether_its_certificate_names_it_and_who_pairs_there() = runTest {
        answer(
            """{"principals":[],"sources":[],"policyFamilies":[],"oauth":{"resource":"https://omnesis.example.com/mcp",""" +
                """"resources":[{"resource":"https://omnesis.example.com/mcp"},""" +
                """{"resource":"https://192.168.1.20:7600/mcp","namesAddress":false,"pairsOnTailnetOnly":true}],""" +
                """"thisComputer":{"state":"listening","gatewayUrl":"https://localhost:7600","namesAddress":false}}}""",
        )
        val oauth = admin.accessOverview().oauth!!
        val (older, current) = oauth.authorized
        assertNull(older.namesAddress)
        assertNull(older.pairsOnTailnetOnly)
        assertEquals(false, current.namesAddress)
        assertEquals(true, current.pairsOnTailnetOnly)
        assertEquals(false, oauth.thisComputer?.namesAddress)
    }

    @Test fun only_an_integrations_code_carries_a_name_and_a_level() = runTest {
        repeat(2) { answer("""{"pairingCode":"FICTION-2486","expiresAt":1}""") }
        admin.createPairing("integration", name = "Kitchen speaker", accessLevelId = "level-1")
        admin.createPairing("ios")
        assertSent("POST /admin/devices/pair", """{"kind":"integration","name":"Kitchen speaker","accessLevelId":"level-1"}""")
        assertSent("POST /admin/devices/pair", """{"kind":"ios"}""")
    }
}
