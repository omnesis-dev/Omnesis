// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import dev.omnesis.android.transport.http.GatewayHttp
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class RecordingOwnerTest {
    private val device = "00000000-0000-4000-8000-000000000001"

    @Test fun canonicalOriginAndDeviceSurviveEquivalentSpelling() {
        val owner = recordingOwnerKey("https://gateway.example.org", device)
        assertNotNull(owner)
        assertEquals(owner, recordingOwnerKey("HTTPS://GATEWAY.EXAMPLE.ORG:443/", device.uppercase()))
        assertNotEquals(owner, recordingOwnerKey("https://other.example.org", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org:8443", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org", "00000000-0000-4000-8000-000000000002"))
    }

    @Test fun pinnedPairingsKeepTheirGatewayBasePath() {
        val owner = recordingOwnerKey("https://gateway.example.org/team-a/", device)
        assertNotNull(owner)
        assertEquals(owner, recordingOwnerKey("https://GATEWAY.EXAMPLE.ORG:443/team-a", device))
        assertEquals(owner, recordingOwnerKey("https://gateway.example.org/old/../team-a/", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org/team-b", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org/team-a//", device))
        assertNotEquals(recordingOwnerKey("https://gateway.example.org/a/b", device),
            recordingOwnerKey("https://gateway.example.org/a//b", device))
    }

    @Test fun ownerEquivalenceMatchesTheProductionTransportPath() {
        val client = OkHttpClient()
        fun api(base: String, token: String = "test-token", generation: String = "test-generation") =
            GatewayHttp(client, base, token, generation).urlFor("recordings/session/chunks/0")
        val base = "https://gateway.example.org/team-a"
        assertEquals(api(base), api("https://GATEWAY.EXAMPLE.ORG:443/team-a/"))
        assertNotEquals(api(base), api("$base//"))
        assertNotEquals(api("https://gateway.example.org/a/b"), api("https://gateway.example.org/a//b"))
        // Credentials rotate independently of the destination and durable owner.
        assertEquals(api(base), api(base, token = "rotated-test-token", generation = "rotated-test-generation"))
        assertEquals(recordingOwnerKey(base, device), recordingOwnerKey("$base/", device))
    }

    @Test fun queryRoutingIsPreservedAndFragmentsNeverChangeTheDestination() {
        val base = "https://gateway.example.org/prefix?route=team-a"
        val owner = recordingOwnerKey(base, device)
        assertNotNull(owner)
        assertEquals(owner, recordingOwnerKey("https://gateway.example.org/prefix/?route=team-a#screen", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org/prefix?route=team-b", device))
        assertNotEquals(owner, recordingOwnerKey("https://gateway.example.org/prefix", device))

        // Exercise the production URL builder over real loopback HTTP: a base
        // query routes the request after the API path, and no fragment is sent.
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("{}"))
            server.start()
            val client = OkHttpClient()
            val http = GatewayHttp(client, server.url("/prefix?route=team-a#screen"), token = null)
            client.newCall(http.newRequest(http.urlFor("recordings")).build()).execute().use {
                assertEquals(200, it.code)
            }
            assertEquals("/prefix/recordings?route=team-a", server.takeRequest().path)
        }
    }

    @Test fun invalidOriginsAndMissingDeviceHaveNoUploadAuthority() {
        for (origin in listOf("http://gateway.example.org", "https://user@gateway.example.org")) {
            assertNull(recordingOwnerKey(origin, device))
        }
        assertNull(recordingOwnerKey("https://gateway.example.org", null))
        assertNull(recordingOwnerKey("https://gateway.example.org", "not-a-device"))
    }
}
