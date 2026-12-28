// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test

class GatewayPairingApprovalHTTPTest {
    @Test fun `paired admin list approval and rejection share the same bearer generation and gateway`() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("""{"items":[{"requestId":"00000000-0000-4000-8000-000000000901","kind":"ios","name":"Test phone","status":"pending","verificationCode":"465 774","expiresAt":1100000}]}"""))
            server.enqueue(MockResponse().setBody("""{"ok":true}"""))
            server.enqueue(MockResponse().setBody("""{"ok":true}"""))
            server.start()
            val transport = OkHttpClient()
            try {
                val client = AdminClient(GatewayHttp(transport, server.url("/").toString(), "synthetic-token", "synthetic-generation"))
                val rows = client.pairingApprovalRequests()
                assertEquals("465 774", rows.single().verificationCode)
                client.decidePairingApproval(rows.single().requestId, true)
                client.decidePairingApproval(rows.single().requestId, false)
                val requests = List(3) { server.takeRequest() }
                assertEquals(listOf("GET", "POST", "POST"), requests.map { it.method })
                assertEquals(listOf("/admin/cloud-pairing/requests", "/admin/cloud-pairing/decision", "/admin/cloud-pairing/decision"), requests.map { it.path })
                for (request in requests) {
                    assertEquals("Bearer synthetic-token", request.getHeader("Authorization"))
                    assertEquals("synthetic-generation", request.getHeader("Omnesis-Pairing-Generation"))
                }
                for ((request, approve) in requests.drop(1).zip(listOf(true, false))) {
                    val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
                    assertEquals(rows.single().requestId, body["requestId"]!!.jsonPrimitive.content)
                    assertEquals(approve, body["approve"]!!.jsonPrimitive.boolean)
                }
            } finally { transport.dispatcher.cancelAll(); transport.connectionPool.evictAll(); transport.dispatcher.executorService.shutdown() }
        }
    }

    private fun <T> withClient(vararg responses: MockResponse, block: suspend (AdminClient, MockWebServer) -> T) = runBlocking {
        MockWebServer().use { server ->
            responses.forEach(server::enqueue)
            server.start()
            val transport = OkHttpClient()
            try { block(AdminClient(GatewayHttp(transport, server.url("/").toString(), "synthetic-token")), server) }
            finally { transport.dispatcher.cancelAll(); transport.connectionPool.evictAll(); transport.dispatcher.executorService.shutdown() }
        }
    }

    @Test fun `trustSignIn is sent only when chosen and request rows decode the sign-in`() {
        withClient(
            MockResponse().setBody("""{"items":[{"requestId":"r","kind":"android","name":"Test phone","status":"pending","verificationCode":"465 774","expiresAt":1,"signIn":"passkey","canTrustSignIn":true,"companion":{"kind":"collector","name":"Test phone"}}]}"""),
            MockResponse().setBody("""{"ok":true}"""), MockResponse().setBody("""{"ok":true}"""), MockResponse().setBody("""{"ok":true}"""),
        ) { client, server ->
            val row = client.pairingApprovalRequests().single()
            assertTrue(row.canTrustSignIn); assertEquals("passkey", row.signIn); assertEquals("collector", row.companion?.kind)
            client.decidePairingApproval("r", true, trustSignIn = true)
            client.decidePairingApproval("r", true)
            client.decidePairingApproval("r", true, companion = true)
            server.takeRequest()
            assertEquals("""{"requestId":"r","approve":true,"trustSignIn":true}""", server.takeRequest().body.readUtf8())
            assertEquals("""{"requestId":"r","approve":true}""", server.takeRequest().body.readUtf8())
            assertEquals("""{"requestId":"r","approve":true,"companion":true}""", server.takeRequest().body.readUtf8())
        }
    }

    @Test fun `a 403 keeps the gateway's message and code, and device rows decode their enrollment`() {
        withClient(
            MockResponse().setResponseCode(403).setBody("""{"error":"Forbidden","code":"FORBIDDEN"}"""),
            MockResponse().setBody("""{"items":[{"id":"d","enrollment":{"method":"automatic","signIn":"google","joinedAt":5}},{"id":"e"}]}"""),
        ) { client, _ ->
            try { client.cloudRelayStatus(); fail("403 accepted") }
            catch (e: dev.omnesis.android.transport.GatewayException.Forbidden) {
                assertEquals("Forbidden", e.body); assertEquals("FORBIDDEN", e.code)
            }
            val rows = client.devices()
            assertEquals("google", rows[0].enrollment?.signIn); assertEquals(5L, rows[0].enrollment?.joinedAt)
            assertNull(rows[1].enrollment)
        }
    }
    /**
     * Defect 6.1 (M4): `gatewayPasskey` names the gateway's page, not whether the owner has a
     * passkey confirmed there. A Google-only owner would only be refused, so "Approve with passkey"
     * is offered only when the gateway says `passkeyApproval: true`; an older gateway that sends
     * nothing, and one that says false, keep the plain approval.
     */
    @Test fun `passkey approval is offered only when the gateway says a confirmed passkey can approve`() {
        val located = """"gatewayPasskey":{"rpId":"relay.example.test","origin":"https://g-abcdefgh.relay.example.test"}"""
        withClient(
            MockResponse().setBody("""{"accountSignIn":true,$located}"""),
            MockResponse().setBody("""{"accountSignIn":true,$located,"passkeyApproval":false}"""),
            MockResponse().setBody("""{"accountSignIn":true,$located,"passkeyApproval":true}"""),
        ) { client, _ ->
            assertNull("An older gateway offered passkey approval", client.pairingPasskeyLocation())
            assertNull("A gateway with no confirmed passkey offered passkey approval", client.pairingPasskeyLocation())
            assertEquals("relay.example.test", client.pairingPasskeyLocation()?.rpId)
        }
    }

    /** A phone asked to step up opens the gateway's own approval page for exactly that request. */
    @Test fun `the approval page is the gateway's own address with the request in the fragment`() {
        withClient { client, server ->
            val id = "00000000-0000-4000-8000-000000000951"
            assertNull("A plain-HTTP address names no page", client.approvalPage(id))
            val base = server.url("/elsewhere?x=1").newBuilder().scheme("https").build()
            val secure = AdminClient(GatewayHttp(OkHttpClient(), base.toString(), "synthetic-token"))
            assertEquals("https://${base.host}:${base.port}/portal/approve#$id", secure.approvalPage(id))
            assertNull(secure.approvalPage("../devices"))
        }
    }

    @Test fun `passkey approval reads the gateway's ceremony and posts the proof to the public routes`() {
        withClient(
            MockResponse().setBody("""{"clientId":"","gatewayFingerprint":"f","webSignIn":false,"accountSignIn":true,"gatewayPasskey":{"rpId":"relay.example.test","origin":"https://g-abcdefgh.relay.example.test"},"passkeyApproval":true}"""),
            MockResponse().setBody("""{"purpose":"approve-request","rpId":"relay.example.test","origin":"https://g-abcdefgh.relay.example.test","challenge":"${"c".repeat(43)}","binding":"${"b".repeat(43)}","webauthnChallenge":"${"w".repeat(43)}","expiresAt":1100000,"later":1}"""),
            MockResponse().setBody("""{"ok":true}"""), MockResponse().setBody("""{"ok":true}"""),
            MockResponse().setResponseCode(404).setBody("""{"error":"Not found"}"""),
            MockResponse().setBody("""{"clientId":"","gatewayFingerprint":"f","webSignIn":false}"""),
        ) { client, server ->
            assertEquals("relay.example.test", client.pairingPasskeyLocation()?.rpId)
            val ceremony = client.pairingApprovalCeremony("r")
            assertEquals("approve-request", ceremony.purpose); assertEquals("c".repeat(43), ceremony.challenge)
            assertEquals("b".repeat(43), ceremony.binding); assertEquals(1_100_000L, ceremony.expiresAt)
            val proof = buildJsonObject { put("type", "gateway-passkey"); put("challenge", "c".repeat(43)); putJsonObject("credential") { put("id", "cred") } }
            client.approvePairingWithPasskey("r", proof, trustSignIn = true)
            client.approvePairingWithPasskey("r", proof)
            // A gateway without the feature, or without an origin of its own, offers no ceremony.
            assertNull(client.pairingPasskeyLocation())
            assertNull(client.pairingPasskeyLocation())
            val requests = List(6) { server.takeRequest() }
            assertEquals(listOf("GET", "POST", "POST", "POST", "GET", "GET"), requests.map { it.method })
            assertEquals(listOf("/devices/account/config", "/devices/account/approval/options", "/devices/account/approval", "/devices/account/approval",
                "/devices/account/config", "/devices/account/config"), requests.map { it.path })
            assertEquals("""{"requestId":"r"}""", requests[1].body.readUtf8())
            assertEquals("""{"requestId":"r","proof":$proof,"trustSignIn":true}""", requests[2].body.readUtf8())
            // No device signature: only a portal's request carries one.
            assertEquals("""{"requestId":"r","proof":$proof}""", requests[3].body.readUtf8())
        }
    }
}
