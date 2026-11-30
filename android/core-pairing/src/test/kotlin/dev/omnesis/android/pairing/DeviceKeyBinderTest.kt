// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.pairing

import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.StatusSnapshot
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Test
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

class DeviceKeyBinderTest {
    private val deviceId = "77777777-6666-4555-8444-333333333333"
    private val challenge = "b".repeat(43)
    private val hour = 60L * 60 * 1000
    private val day = 24 * hour
    private val start = 1_800_000_000_000L
    private val client = OkHttpClient()
    private val credentialKey = "gateway.credential.v1"
    private fun status(capabilities: String?) = OmnesisJson.decodeFromString<StatusSnapshot>(
        if (capabilities == null) """{"documents":{"total":0}}""" else """{"documents":{"total":0},"capabilities":$capabilities}""",
    )
    private val advertising = status("""{"taskNoteCapture":{"min":1,"max":1},"deviceKeyBinding":{"min":1,"max":1}}""")

    private fun bundle(generation: String, recorded: Boolean = false) = PairingCredentialBundle(
        url = "https://gateway.example.test", token = "device-token", pairingGeneration = generation, accountId = "local",
        deviceId = deviceId, name = "Test phone", scopes = listOf("read"), tlsMode = "system",
        deviceKeyRecorded = recorded,
    )

    private fun service(store: InMemoryStore = InMemoryStore(), generation: String = "generation-1"): PairingService {
        store.set(credentialKey, OmnesisJson.encodeToString(bundle(generation)))
        return PairingService(store)
    }

    private fun http(server: MockWebServer, pairing: Pairing) =
        GatewayHttp(client, server.url("/"), pairing.token, pairing.pairingGeneration)

    private fun challengeResponse() = MockResponse().setBody("""{"challenge":"$challenge","expiresAt":1}""")
    private fun boundResponse() = MockResponse().setBody("""{"bound":true}""")
    private fun conflict(code: String) =
        MockResponse().setResponseCode(409).setBody("""{"error":"Conflict","code":"$code"}""")

    private suspend fun bindAgainst(
        binder: DeviceKeyBinder,
        service: PairingService,
        vararg responses: MockResponse,
        gatewayStatus: StatusSnapshot = advertising,
    ): Pair<Boolean, Int> = MockWebServer().use { server ->
        responses.forEach(server::enqueue)
        val pairing = service.current()!!
        val settled = binder.bind(pairing, gatewayStatus, http(server, pairing), service)
        settled to server.requestCount
    }

    @Test fun `a paired device signs the exact transcript and sends exactly three fields`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        val pairingService = service()
        val pairing = pairingService.current()!!
        MockWebServer().use { server ->
            server.enqueue(challengeResponse())
            server.enqueue(boundResponse())
            assertTrue(DeviceKeyBinder({ key }, { start }).bind(pairing, advertising, http(server, pairing), pairingService))
            val first = server.takeRequest()
            assertEquals("/devices/key/challenge", first.path)
            assertEquals("POST", first.method)
            assertEquals("Bearer device-token", first.getHeader("Authorization"))
            assertEquals("{}", first.body.readUtf8())
            val second = server.takeRequest()
            assertEquals("/devices/key/bind", second.path)
            assertEquals("Bearer device-token", second.getHeader("Authorization"))
            val body = Json.parseToJsonElement(second.body.readUtf8()).jsonObject
            assertEquals(setOf("devicePublicKey", "challenge", "signature"), body.keys)
            assertEquals(key.publicKey, body["devicePublicKey"]!!.jsonPrimitive.content)
            assertEquals(challenge, body["challenge"]!!.jsonPrimitive.content)
            val verifier = Signature.getInstance("SHA256withECDSA")
            verifier.initVerify(
                KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.getUrlDecoder().decode(key.publicKey))),
            )
            verifier.update(DeviceEnrollmentContract.deviceKeyBindingTranscript(deviceId, challenge, key.publicKey))
            assertTrue(verifier.verify(Base64.getUrlDecoder().decode(body["signature"]!!.jsonPrimitive.content)))
        }
    }

    @Test fun `a settled pairing is not asked again, even much later`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        val pairingService = service()
        assertEquals(true to 2, bindAgainst(DeviceKeyBinder({ key }, { start }), pairingService, challengeResponse(), boundResponse()))
        val later = DeviceKeyBinder({ key }, { start + 90 * day })
        assertFalse(later.due(pairingService.current()!!, pairingService))
        assertEquals(false to 0, bindAgainst(later, pairingService, challengeResponse(), boundResponse()))
    }

    @Test fun `a new pairing generation binds again`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        val store = InMemoryStore()
        val first = service(store, generation = "generation-1")
        assertEquals(true to 2, bindAgainst(DeviceKeyBinder({ key }, { start }), first, challengeResponse(), boundResponse()))
        // A repair keeps the device id and issues a new token row, whose device row has lost its key.
        store.set(credentialKey, OmnesisJson.encodeToString(bundle("generation-2")))
        val repaired = PairingService(store)
        val binder = DeviceKeyBinder({ key }, { start + hour })
        assertTrue(binder.due(repaired.current()!!, repaired))
        assertEquals(true to 2, bindAgainst(binder, repaired, challengeResponse(), boundResponse()))
        assertFalse(binder.due(repaired.current()!!, repaired))
    }

    @Test fun `a gateway that does not advertise binding is sent nothing, and binds as soon as it does`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        val pairingService = service()
        val binder = DeviceKeyBinder({ key }, { start })
        for (silent in listOf(
            status(null),
            status("""{"taskNoteCapture":{"min":1,"max":1}}"""),
            status("""{"deviceKeyBinding":{"min":2,"max":2}}"""),
        )) {
            assertEquals(false to 0, bindAgainst(binder, pairingService, challengeResponse(), boundResponse(), gatewayStatus = silent))
        }
        // Not asking records nothing, so no retry delay holds back the first advertising gateway.
        assertNull(pairingService.deviceKeyBindingAttempt())
        assertEquals(true to 2, bindAgainst(binder, pairingService, challengeResponse(), boundResponse()))
    }

    @Test fun `status reads that race each other send one binding between them`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        val pairingService = service()
        val pairing = pairingService.current()!!
        val binder = DeviceKeyBinder({ key }, { start })
        MockWebServer().use { server ->
            server.enqueue(challengeResponse().setBodyDelay(300, java.util.concurrent.TimeUnit.MILLISECONDS))
            server.enqueue(boundResponse())
            server.enqueue(challengeResponse())
            server.enqueue(boundResponse())
            val http = http(server, pairing)
            val first = async(Dispatchers.IO) { binder.bind(pairing, advertising, http, pairingService) }
            // The second read arrives while the first binding waits on its challenge.
            while (server.requestCount == 0) yield()
            val second = async(Dispatchers.IO) { binder.bind(pairing, advertising, http, pairingService) }
            assertEquals(setOf(true, false), setOf(first.await(), second.await()))
            // A read after the first has settled finds its record.
            assertFalse(binder.bind(pairing, advertising, http, pairingService))
            assertEquals(2, server.requestCount)
        }
    }

    @Test fun `a server error, a missing route or a dropped connection waits a day, then tries again`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        for (failure in listOf(
            arrayOf(MockResponse().setResponseCode(404)),
            arrayOf(MockResponse().setResponseCode(500)),
            arrayOf(challengeResponse(), MockResponse().setResponseCode(503)),
            arrayOf(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START)),
            arrayOf(challengeResponse(), MockResponse().setBody("not json")),
            arrayOf(MockResponse().setResponseCode(401)),
            arrayOf(challengeResponse(), MockResponse().setResponseCode(403).setBody("""{"error":"Refused","code":"DEVICE_KEY_BINDING_REFUSED"}""")),
            arrayOf(challengeResponse(), MockResponse().setResponseCode(409).setBody("""{"error":"Other","code":"SOMETHING_ELSE"}""")),
        )) {
            val pairingService = service()
            val (settled, _) = bindAgainst(DeviceKeyBinder({ key }, { start }), pairingService, *failure)
            assertFalse(settled)
            val pairing = pairingService.current()!!
            assertFalse(DeviceKeyBinder({ key }, { start + day - 1 }).due(pairing, pairingService))
            assertEquals(false to 0, bindAgainst(DeviceKeyBinder({ key }, { start + day - 1 }), pairingService, challengeResponse(), boundResponse()))
            val nextDay = DeviceKeyBinder({ key }, { start + day })
            assertTrue(nextDay.due(pairing, pairingService))
            assertEquals(true to 2, bindAgainst(nextDay, pairingService, challengeResponse(), boundResponse()))
        }
    }

    @Test fun `a gateway holding another key for either side settles the pairing`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        for (code in listOf("DEVICE_KEY_DIFFERS", "DEVICE_KEY_HELD_ELSEWHERE")) {
            val pairingService = service()
            assertEquals(true to 2, bindAgainst(DeviceKeyBinder({ key }, { start }), pairingService, challengeResponse(), conflict(code)))
            assertFalse(DeviceKeyBinder({ key }, { start + 30 * day }).due(pairingService.current()!!, pairingService))
        }
    }

    @Test fun `a key that cannot be loaded is quiet, unsettled and asks the gateway nothing`(): Unit = runBlocking {
        val pairingService = service()
        val broken = DeviceKeyBinder({ throw java.security.KeyStoreException("no keystore") }, { start })
        assertEquals(false to 0, bindAgainst(broken, pairingService, challengeResponse(), boundResponse()))
        assertFalse(broken.due(pairingService.current()!!, pairingService))
        assertTrue(DeviceKeyBinder({ softwareDeviceKey() }, { start + day }).due(pairingService.current()!!, pairingService))
    }

    @Test fun `binding leaves the stored credential and the rotation flag exactly as they were`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        val store = InMemoryStore()
        val pairingService = service(store)
        val before = store.get(credentialKey)
        bindAgainst(DeviceKeyBinder({ key }, { start }), pairingService, challengeResponse(), boundResponse())
        assertEquals(before, store.get(credentialKey))
        assertFalse(pairingService.current()!!.deviceKeyRecorded)
        assertFalse(DeviceTokenRotator({ key }, { start + 31 * day }).due(pairingService.current()!!))
    }

    @Test fun `an attempt for a pairing replaced meanwhile is not recorded against the new one`(): Unit = runBlocking {
        val key = softwareDeviceKey()
        val store = InMemoryStore()
        val pairingService = service(store, generation = "generation-1")
        val stale = pairingService.current()!!
        store.set(credentialKey, OmnesisJson.encodeToString(bundle("generation-2")))
        MockWebServer().use { server ->
            server.enqueue(challengeResponse()); server.enqueue(boundResponse())
            DeviceKeyBinder({ key }, { start }).bind(stale, advertising, http(server, stale), pairingService)
        }
        assertTrue(DeviceKeyBinder({ key }, { start }).due(pairingService.current()!!, pairingService))
    }

    @Test fun `unpairing forgets the record and a pairing without a device id is never bound`() {
        val key = softwareDeviceKey()
        val store = InMemoryStore()
        val pairingService = service(store)
        assertTrue(pairingService.recordDeviceKeyBindingAttempt(pairingService.current()!!, "{}"))
        pairingService.unpair()
        assertNull(store.get("gateway.deviceKeyBinding.v1"))
        val noDevice = Pairing(url = "https://gateway.example.test", token = "device-token", deviceId = null, gatewayName = null)
        assertFalse(DeviceKeyBinder({ key }, { start }).due(noDevice, pairingService))
    }

    @Test fun `an unreadable record is treated as no record`() {
        val store = InMemoryStore()
        val pairingService = service(store)
        store.set("gateway.deviceKeyBinding.v1", "not json")
        assertTrue(DeviceKeyBinder({ softwareDeviceKey() }, { start }).due(pairingService.current()!!, pairingService))
    }
}
