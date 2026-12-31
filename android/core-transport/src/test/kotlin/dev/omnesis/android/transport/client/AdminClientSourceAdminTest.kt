// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.ResyncNotOffered
import dev.omnesis.android.transport.dto.HistoryImportSpec
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SourceWaitingDecision
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class AdminClientSourceAdminTest {
    @get:Rule val gateway = AdminGatewayRule()

    private fun answer(body: String) = gateway.server.enqueue(MockResponse().setBody(body))

    private fun sentBody() = gateway.server.takeRequest().body.readUtf8()

    @Test fun an_open_ended_pause_sends_an_explicit_null() = runTest {
        answer("""{"pause":{"until":null},"excludedDomains":["example.com"]}""")
        answer("""{"pause":{"until":1700},"excludedDomains":[]}""")
        val policy = gateway.client.pauseWebCapture(null)
        assertNull(policy.pause!!.until)
        assertNull("a gateway without screenshots", policy.screenshots)
        assertEquals("""{"until":null}""", sentBody())
        assertEquals(1700L, gateway.client.pauseWebCapture(1700).pause?.until)
        assertEquals("""{"until":1700}""", sentBody())
    }

    @Test fun excluding_a_domain_reports_what_was_deleted() = runTest {
        answer("""{"policy":{"pause":null,"excludedDomains":["example.org"]},"purged":4}""")
        answer("""{"pause":null,"excludedDomains":[]}""")
        val result = gateway.client.excludeWebDomain("example.org", purge = true)
        assertEquals(4, result.purged)
        assertEquals(listOf("example.org"), result.policy.excludedDomains)
        assertEquals("""{"domain":"example.org","purge":true}""", sentBody())
        assertEquals(emptyList<String>(), gateway.client.includeWebDomain("example.org").excludedDomains)
        gateway.server.takeRequest().also {
            assertEquals("DELETE", it.method)
            assertEquals("/web-capture-policy/excluded-domains/example.org", it.path)
        }
    }

    @Test fun a_member_resync_is_refused_unless_the_gateway_offers_the_mode() = runTest {
        // Without `resyncModes` the gateway ignores the mode and deletes, so nothing is sent.
        answer("""{"items":[{"id":"notes:main","type":"notes","deviceId":"a","members":["a","b"],"multiDeviceMode":"partitioned"}]}""")
        val refused = runCatching { gateway.client.resyncSourceMember("notes:main", "b", ResyncMode.IN_PLACE) }
        assertTrue(refused.exceptionOrNull() is ResyncNotOffered)
        assertEquals(1, gateway.server.requestCount)
    }

    @Test fun a_member_resync_names_the_device() = runTest {
        answer(
            """{"items":[{"id":"notes:main","type":"notes","deviceId":"a","members":["a","b"],
               "multiDeviceMode":"partitioned","resyncModes":["in-place","from-scratch"]}]}""",
        )
        answer("""{"mode":"from-scratch","scope":"stream","deviceIds":["b"]}""")
        val outcome = gateway.client.resyncSourceMember("notes:main", "b", ResyncMode.FROM_SCRATCH)
        assertEquals("stream", outcome.scope)
        assertEquals(listOf("b"), outcome.deviceIds)
        gateway.server.takeRequest()
        assertEquals("""{"mode":"from-scratch","deviceId":"b"}""", sentBody())
    }

    @Test fun a_waiting_answer_names_the_source_device_and_decision() = runTest {
        answer("""{"ok":true}""")
        gateway.client.decideWaiting("notes:local", "dev_travel", SourceWaitingDecision.STOP_WAITING)
        val request = gateway.server.takeRequest()
        assertEquals("POST /admin/sources/notes:local/devices/dev_travel/waiting", "${request.method} ${request.path}")
        assertEquals("""{"decision":"stop-waiting"}""", request.body.readUtf8())
    }

    @Test fun a_sync_reads_both_answer_shapes() = runTest {
        answer("""{"deviceId":"a","result":{"triggered":0,"disabled":1}}""")
        answer("accepted")
        answer("""{"results":[{"deviceId":"a","ok":true,"triggered":1},{"deviceId":"b","ok":false,"error":"offline"}]}""")
        assertEquals(1, gateway.client.syncSource("notes:main").result?.disabled)
        assertNull("accepted, with nothing to say", gateway.client.syncSource("notes:main").result)
        val shared = gateway.client.syncSource("notes:main")
        assertEquals(listOf(true, false), shared.results!!.map { it.ok })
    }

    @Test fun a_revoke_carries_the_reviewed_impact() = runTest {
        repeat(2) { answer("{}") }
        gateway.client.revokeReviewedDevice("dev_a", "f".repeat(64))
        gateway.client.withdrawRelayPushConsent("dev_a")
        assertEquals("/admin/devices/dev_a?impactFingerprint=${"f".repeat(64)}", gateway.server.takeRequest().path)
        assertEquals("/admin/devices/dev_a/push-relay-consent", gateway.server.takeRequest().path)
    }

    @Test fun an_update_reports_each_device() = runTest {
        answer(
            """{"targetVersion":"1.2.3","devices":[{"id":"a","name":"Studio","state":"pending"},
               {"id":"b","name":"Den","state":"refused","detail":"Update it on its own machine."}]}""",
        )
        val response = gateway.client.requestFleetUpdate(listOf("a", "b"))
        assertEquals("""{"deviceIds":["a","b"]}""", sentBody())
        assertEquals(listOf(false, true), response.devices.map { it.declined })
    }

    @Test fun a_device_row_reads_its_build_trust_and_notifications() = runTest {
        answer(
            """{"items":[{"id":"a","name":"Studio","kind":"collector","version":"1.0.0","versionState":"behind",
               "updateDisposition":{"kind":"update"},"needsPairing":true,
               "pushPlan":{"reasonCode":"relay-disabled"},"relayConsent":{"appId":"org.example.app","grantedAt":5},
               "tlsTrust":{"status":"pinned-renews","renewsAt":"2027-01-01T00:00:00Z","remedy":"Run `x`","updateFollows":true},
               "revocationImpact":{"fingerprint":"abc","corpusCredentials":[{"principalName":"Helper","credentialLabel":null}]}},
               {"id":"b","name":"Old","kind":"ios"}]}""",
        )
        val (device, old) = gateway.client.devices()
        assertEquals("update", device.updateDisposition?.kind)
        assertEquals("org.example.app", device.relayConsent?.appId)
        assertTrue(device.tlsTrust!!.updateFollows)
        assertEquals("Helper", device.revocationImpact?.corpusCredentials?.single()?.principalName)
        assertFalse(old.needsPairing)
        assertNull(old.updateDisposition)
    }

    @Test fun a_history_import_form_shows_and_sends_only_what_applies() {
        val spec = OmnesisJson.decodeFromString<HistoryImportSpec>(
            """{"label":"Import","fields":[
              {"key":"kind","label":"Kind","type":"select","required":true,"options":[{"value":"phone","label":"Phone"}]},
              {"key":"folder","label":"Folder","type":"directory","required":true,"when":{"field":"kind","equals":"phone"}},
              {"key":"key","label":"Key","type":"hologram"}]}""",
        )
        assertEquals(listOf("kind", "key"), spec.visibleFields(emptyMap()).map { it.key })
        assertFalse(spec.isComplete(mapOf("kind" to "phone", "folder" to "  ")))
        val filled = mapOf("kind" to "phone", "folder" to " /backup ", "key" to "")
        assertTrue(spec.isComplete(filled))
        assertEquals(mapOf("kind" to "phone", "folder" to "/backup"), spec.submission(filled))
    }

    private fun feed() = HistoryImportEventSource(
        OkHttpClient(), gateway.server.url("/").toString(), "tok", quietMs = 300, retryDelayMs = 1,
    )

    private fun frames(vararg events: Pair<String, String>) =
        events.joinToString("") { (name, data) -> "event: $name\ndata: $data\n\n" }

    @Test fun a_quiet_or_broken_feed_is_opened_again_until_the_import_ends() = runBlocking {
        gateway.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        gateway.server.enqueue(
            MockResponse().setBody(
                frames("snapshot" to """{"state":"running","phase":"Reading","processed":3,"total":9}""", "import" to "{oops"),
            ),
        )
        gateway.server.enqueue(
            MockResponse().setBody(
                frames("import" to """{"type":"complete","ok":true,"imported":7,"merged":2,"skipped":1}"""),
            ),
        )
        assertEquals(
            listOf(
                HistoryImportEvent.Progress("Reading", 3, 9),
                HistoryImportEvent.Finished(true, 7, 2, 1, null),
            ),
            feed().follow("notes:main", "flow 1").toList(),
        )
        assertEquals("/admin/sources/notes:main/import-history/events?flowId=flow%201", gateway.server.takeRequest().path)
    }

    @Test fun a_feed_the_gateway_no_longer_knows_fails() {
        gateway.server.enqueue(MockResponse().setResponseCode(404))
        assertThrows(GatewayException.NotFound::class.java) {
            runBlocking { feed().follow("notes:main", "gone").toList() }
        }
    }
}
