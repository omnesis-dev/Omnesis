// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.EnrichShare
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareNote
import dev.omnesis.android.transport.http.GatewayHttp
import java.nio.file.Files
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareClientTest {
    @Test fun multipartUsesManifestIndexesAndSeparateAnnotation() = runTest {
        MockWebServer().use { server ->
            server.start()
            val client = NotesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))
            val file = Files.createTempFile("spec", ".txt").toFile()
            try {
                file.writeText("Diagram")
                val note = ShareNote(
                    "example", "2026-04-01T00:00:00Z", "android-share",
                    listOf(
                        ShareItem.Quote("A passage"),
                        ShareItem.Link("https://example.com/a?t=83", LinkDepth.OFF),
                        ShareItem.Attachment("guide.txt", "text/plain", keepOriginal = true),
                    ), text = "Compare",
                )
                server.enqueue(MockResponse().setResponseCode(202).setBody("""{"id":"example","status":"pending"}"""))
                assertEquals("pending", client.share(note, mapOf(2 to file)).status)
                val request = server.takeRequest()
                assertEquals("/notes/share", request.path)
                assertEquals("Bearer tok", request.getHeader("Authorization"))
                val wire = request.body.readUtf8()
                assertTrue(wire.contains("name=\"item2\""))
                assertTrue(wire.contains("Diagram"))
                assertFalse(wire.contains(file.path))
                val body = wire.substringAfter("\r\n\r\n").substringBefore("\r\n")
                assertEquals(note, OmnesisJson.decodeFromString<ShareNote>(body))
                assertTrue(body.contains(""""kind":"url","url":"https://example.com/a?t=83","enrich":"off""""))
                assertTrue(body.contains(""""kind":"file""""))
                assertTrue(body.contains(""""kind":"text""""))
                assertEquals("\"Compare\"", OmnesisJson.parseToJsonElement(body).jsonObject["text"].toString())
            } finally { file.delete() }
        }
    }

    @Test fun receiptAndManualEnrichmentUseEncodedIdAndPrivateOriginal() = runTest {
        MockWebServer().use { server ->
            server.start()
            val client = NotesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))
            server.enqueue(MockResponse().setBody("""{"id":"a/b","status":"partial","items":[
               {"kind":"url","name":"Example","status":"blocked","extra":42}]}"""))
            assertEquals("blocked", client.shareReceipt("a/b").items.single().status)
            val read = server.takeRequest()
            assertEquals("/notes/share/a%2Fb", read.path)
            assertEquals("no-store", read.getHeader("Cache-Control"))
            server.enqueue(MockResponse().setBody("""{"id":"a/b","status":"ready","items":[
               {"kind":"url","name":"Example","status":"ready","documentId":"doc","enrich":"full"}]}"""))
            assertEquals("doc", client.shareReceipt("a/b", summary = true).items.single().documentId)
            val summary = server.takeRequest()
            assertEquals("/notes/share/a%2Fb?summary=1", summary.path)
            assertEquals("no-store", summary.getHeader("Cache-Control"))
            server.enqueue(MockResponse().setResponseCode(202).setBody("""{"id":"a/b","status":"pending"}"""))
            client.enrichShare("a/b", EnrichShare(0, LinkDepth.FULL))
            val retry = server.takeRequest()
            assertEquals("/notes/share/a%2Fb/enrich", retry.path)
            assertEquals("""{"index":0,"enrich":"full"}""", retry.body.readUtf8())
            server.enqueue(MockResponse().setBody("Guide"))
            assertEquals("Guide", client.shareOriginal("a/b", 2).decodeToString())
            val original = server.takeRequest()
            assertEquals("/notes/share/a%2Fb/original/2", original.path)
            assertEquals("no-store", original.getHeader("Cache-Control"))
        }
    }
}
