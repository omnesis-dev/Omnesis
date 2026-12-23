// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SerializedDescriptor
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

/** Wire contract for what surrounds a search and a document. All data is invented. */
class SearchClientReadinessTest {

    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun client() = SearchClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    @Test
    fun readiness_decodes_the_indexer_and_its_absence() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"graphContextAvailable":true,"indexer":{"status":"loading-model","progress":0.4,"stage":"warmup","message":"Almost there"}}""",
            ),
        )
        val readiness = client().readiness()
        assertEquals("loading-model", readiness.indexer?.status)
        assertEquals(0.4, readiness.indexer?.progress ?: 0.0, 1e-9)
        assertEquals("/search/readiness", server.takeRequest().path)

        server.enqueue(MockResponse().setBody("""{"graphContextAvailable":true}"""))
        val old = client().readiness()
        assertTrue(old.graphContextAvailable)
        assertNull(old.indexer)
    }

    @Test
    fun document_dates_decode_and_tolerate_missing_fields() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"dates":[{"kind":"date","resolvedStart":"2026-08-04","text":"4 August"},
                   {"kind":"range","resolvedEnd":"2026-09","mod":"before","text":"before September"},{}]}""",
            ),
        )
        val dates = client().documentDates("d1")
        assertEquals("/documents/d1/dates", server.takeRequest().path)
        assertEquals("2026-08-04", dates[0].resolvedStart)
        assertEquals("before", dates[1].mod)
        assertEquals("", dates[2].kind)
    }

    @Test
    fun a_document_names_its_device_only_when_the_gateway_does() {
        val base = "\"id\":\"d1\",\"provider_id\":\"notes:local\",\"source_id\":\"notes:local\"," +
            "\"external_id\":\"e1\",\"title\":\"Checklist\",\"source_created_at\":\"2026-01-02T00:00:00Z\""
        val shared = OmnesisJson.decodeFromString<DocumentDetail>("""{$base,"stream_id":"device-1","device_name":"Studio laptop"}""")
        assertEquals("device-1", shared.streamId)
        assertEquals("Studio laptop", shared.deviceName)
        val old = OmnesisJson.decodeFromString<DocumentDetail>("{$base}")
        assertNull(old.streamId)
        assertNull(old.deviceName)
    }

    @Test
    fun a_descriptor_is_not_experimental_unless_it_says_so() {
        assertTrue(OmnesisJson.decodeFromString<SerializedDescriptor>("""{"id":"a","name":"A","experimental":true}""").experimental)
        assertFalse(OmnesisJson.decodeFromString<SerializedDescriptor>("""{"id":"a","name":"A"}""").experimental)
    }
}
