// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.DocumentPreviewUpload
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The routes that keep, delete and look up document pictures. */
class DocumentPreviewClientTest {
    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun http() = GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok")

    private val upload = DocumentPreviewUpload("google-photos", "photos:local", "41", "image/jpeg", 768, 512, "2026-03-04T07:00:00Z", "AAEC")

    @Test
    fun an_upload_names_the_document_as_its_push_did() = runTest {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        DocumentsClient(http()).uploadPreview(upload)
        val request = server.takeRequest()
        assertEquals("PUT", request.method)
        assertEquals("/documents/preview", request.path)
        val body = OmnesisJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("41", body["externalId"]!!.jsonPrimitive.content)
        assertEquals("AAEC", body["image"]!!.jsonPrimitive.content)
        assertEquals("768", body["width"]!!.jsonPrimitive.content)
    }

    @Test
    fun a_refusal_carries_its_retry_after() = runTest {
        server.enqueue(MockResponse().setResponseCode(503).setHeader("Retry-After", "120"))
        server.enqueue(MockResponse().setResponseCode(503).setHeader("Retry-After", "Wed, 04 Mar 2026 07:00:00 GMT"))
        val client = DocumentsClient(http())
        assertEquals(120L, refusal { client.uploadPreview(upload) }.retryAfterSeconds)
        assertNull(refusal { client.uploadPreview(upload) }.retryAfterSeconds)
    }

    private suspend fun refusal(call: suspend () -> Unit): GatewayException.ServerError =
        try {
            call()
            error("expected a refusal")
        } catch (e: GatewayException.ServerError) {
            e
        }

    @Test
    fun deleting_names_the_source_and_returns_the_count() = runTest {
        server.enqueue(MockResponse().setBody("""{"deleted":12}"""))
        assertEquals(12, DocumentsClient(http()).deletePreviews("photos:local"))
        val request = server.takeRequest()
        assertEquals("DELETE", request.method)
        assertEquals("/documents/previews", request.requestUrl!!.encodedPath)
        assertEquals("photos:local", request.requestUrl!!.queryParameter("sourceId"))
    }

    @Test
    fun pictures_are_looked_up_a_hundred_ids_at_a_time() = runTest {
        server.enqueue(
            MockResponse().setBody(
                """{"docs":{"d0":{"id":"d0","title":"Harbour","preview":{"url":"/documents/d0/preview"}},"d1":{"id":"d1"},"d2":{"id":"d2","preview":5},"d3":{"id":"d3","preview":{"url":"/documents/d3/preview"}}}}""",
            ),
        )
        server.enqueue(MockResponse().setBody("""{"docs":{"d100":{"id":"d100","preview":{"url":"/documents/d100/preview"}}}}"""))
        val found = SearchClient(http()).documentPictures((0..100).map { "d$it" } + "d0")
        assertEquals(setOf("d0", "d3", "d100"), found.keys)
        val first = server.takeRequest()
        assertEquals("/documents/bulk", first.path)
        val body = OmnesisJson.parseToJsonElement(first.body.readUtf8()).jsonObject
        assertEquals(100, body["ids"]!!.jsonArray.size)
        assertEquals("true", body["summary"]!!.jsonPrimitive.content)
        assertEquals(1, OmnesisJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject["ids"]!!.jsonArray.size)
    }

    @Test
    fun descriptions_are_asked_for_with_the_text_they_come_with() = runTest {
        server.enqueue(
            MockResponse().setBody("""{"docs":{"d3":{"id":"d3","content":"dusk.jpg","caption":{"text":"A boat at dusk.","model":"local/vision"}}}}"""),
        )
        val found = SearchClient(http()).documentPictures(listOf("d3"), withDescriptions = true)
        assertEquals("A boat at dusk.", found["d3"]!!.caption!!.text)
        val body = OmnesisJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals("false", body["summary"]!!.jsonPrimitive.content)
    }

    @Test
    fun no_ids_ask_nothing() = runTest {
        assertTrue(SearchClient(http()).documentPictures(emptySet()).isEmpty())
        assertEquals(0, server.requestCount)
    }
}
