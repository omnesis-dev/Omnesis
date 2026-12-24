// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PrivacyPolicyDeletion
import dev.omnesis.android.transport.dto.PrivacyPolicyFamilySummary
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
import org.junit.Before
import org.junit.Test

/** Changing policies and the approval hook: what is sent, and answers from older and newer gateways. All data is invented. */
class PrivacyPolicyClientTest {
    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun client() = PrivacyPolicyClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    private fun answer(body: String, code: Int = 200) = server.enqueue(MockResponse().setResponseCode(code).setBody(body))

    private val document =
        """{"policy":"x","revision":"r2","updatedAt":1,"generation":7,"familyId":"p/1","familyName":"Desk","familyVersion":3}"""

    @Test fun `every write addresses its policy and names the revision it changes`() = runTest {
        repeat(5) { answer(document) }
        answer("", 204)
        val client = client()
        client.save("p/1", "new", "r1")
        client.rename("p/1", "Desk")
        client.restore("p/1", 2, "r1")
        client.duplicate("p/1", "Desk copy")
        val created = client.create("Travel", "balanced")
        client.delete("p/1")

        assertEquals("p/1", created.familyId)
        assertEquals("Desk", created.familyName)
        val sent = List(6) { server.takeRequest() }
        assertEquals(
            listOf(
                "PATCH /admin/privacy/policies/p%2F1",
                "PATCH /admin/privacy/policies/p%2F1",
                "POST /admin/privacy/policies/p%2F1/restore",
                "POST /admin/privacy/policies/p%2F1/fork",
                "POST /admin/privacy/policies",
                "DELETE /admin/privacy/policies/p%2F1",
            ),
            sent.map { "${it.method} ${it.path}" },
        )
        assertEquals(
            listOf(
                """{"policy":"new","expectedRevision":"r1"}""",
                """{"name":"Desk"}""",
                """{"version":2,"expectedRevision":"r1"}""",
                """{"name":"Desk copy"}""",
                """{"name":"Travel","templateId":"balanced"}""",
            ),
            sent.take(5).map { it.body.readUtf8() },
        )
    }

    @Test fun `history keeps a version whose action this app does not know`() = runTest {
        answer(
            """{"versions":[{"familyVersion":3,"revision":"r3","createdAt":3,"action":"restore","restoredFromVersion":1,"generation":9},
            {"familyVersion":2,"revision":"r2","createdAt":2,"action":"merged"}],"pageInfo":{"hasMore":true,"limit":2,"nextBeforeVersion":2}}""",
        )
        answer("""{"versions":[]}""")
        val page = client().history("p", beforeVersion = 4)
        assertEquals(listOf("restore", "merged"), page.versions.map { it.action })
        assertEquals(1, page.versions[0].restoredFromVersion)
        assertEquals(2, page.pageInfo.nextBeforeVersion)
        assertEquals("/admin/privacy/policies/p/history?limit=50&beforeVersion=4", server.takeRequest().path)
        assertNull(client().history("p").pageInfo.nextBeforeVersion)
    }

    @Test fun `one version carries its text`() = runTest {
        answer("""{"version":{"familyVersion":2,"revision":"r2","policy":"Older text."}}""")
        assertEquals("Older text.", client().versionText("p", 2))
        assertEquals("/admin/privacy/policies/p/history/2", server.takeRequest().path)
    }

    @Test fun `whether a policy can be deleted reads apart from a gateway that does not say`() {
        fun summary(field: String) = OmnesisJson.decodeFromString<PrivacyPolicyFamilySummary>("""{"id":"p","name":"Desk"$field}""")
        assertEquals(PrivacyPolicyDeletion.Unreported, summary("").deletion)
        assertEquals(PrivacyPolicyDeletion.Allowed, summary(""","deletionBlockedReason":null""").deletion)
        assertEquals(PrivacyPolicyDeletion.Blocked("In use."), summary(""","deletionBlockedReason":"In use."""").deletion)
    }

    @Test fun `saving the hook sends the key only when there is one and returns the credential`() = runTest {
        val grant = """{"enabled":true,"url":"https://approvals.example.org/hook","publicKey":null,"bearerToken":"example-credential"}"""
        answer(grant)
        answer(grant)
        val saved = client().saveApprovalHook("https://approvals.example.org/hook", null) { _, _ -> error("not asked") }
        client().saveApprovalHook("https://approvals.example.org/hook", "PEM") { _, _ -> error("not asked") }
        assertEquals("example-credential", saved.bearerToken)
        assertTrue(saved.settings.enabled)
        assertFalse("a credential never reaches a log", saved.toString().contains("example-credential"))
        server.takeRequest().also {
            assertEquals("PUT /admin/privacy/approval-hook", "${it.method} ${it.path}")
            assertEquals("""{"url":"https://approvals.example.org/hook"}""", it.body.readUtf8())
        }
        assertEquals("""{"url":"https://approvals.example.org/hook","publicKey":"PEM"}""", server.takeRequest().body.readUtf8())
    }

    @Test fun `replacing the credential confirms with the passkey and is sent again`() = runTest {
        answer(
            """{"error":"x","code":"STEP_UP_REQUIRED","detail":{"method":"POST","path":"/admin/privacy/approval-hook/rotate","bodySha256":"0"}}""",
            428,
        )
        answer("""{"ceremony":"c","page":"https://gateway.example.test/portal/step-up#c"}""")
        answer("""{"stepUpId":"once"}""")
        answer("""{"enabled":true,"url":"https://approvals.example.org/hook","publicKey":null,"bearerToken":"next"}""")
        val grant = client().rotateApprovalHook { _, _ -> "omnesis-step-up://done?ceremony=c" }
        assertEquals("next", grant.bearerToken)
        val sent = List(4) { server.takeRequest() }
        assertEquals("/admin/privacy/approval-hook/rotate", sent[3].path)
        assertEquals("once", sent[3].getHeader("X-Omnesis-Step-Up"))
    }

    @Test fun `a gateway without hooks answers not found`() = runTest {
        answer("{}", 404)
        assertTrue(runCatching { client().approvalHook() }.exceptionOrNull() is GatewayException.NotFound)
    }
}
