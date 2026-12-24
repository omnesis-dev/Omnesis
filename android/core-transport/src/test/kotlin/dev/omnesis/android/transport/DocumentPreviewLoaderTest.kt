// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.http.GatewayHttp
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DocumentPreviewLoaderTest {
    @get:Rule val folder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private lateinit var directory: File
    private val picture = byteArrayOf(1, 2, 3, 4)
    private val preview = DocumentPreview("/documents/doc-1/preview", capturedAt = "2026-03-04T07:00:00Z")

    @Before fun setUp() {
        server = MockWebServer()
        server.start()
        directory = File(folder.root, "pictures")
    }

    @After fun tearDown() { server.shutdown() }

    private fun cache() = DocumentPreviewCache(directory)

    /** A loader as a fresh launch of the app has it, over whatever is on disk. */
    private fun loader(cache: DocumentPreviewCache = cache()) =
        DocumentPreviewLoader(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"), cache)

    private fun ok(bytes: ByteArray = picture, etag: String = "\"a\"") =
        MockResponse().setHeader("ETag", etag).setBody(okio.Buffer().write(bytes))

    @Test
    fun a_picture_is_read_once_with_the_token_and_then_served_from_memory() = runBlocking {
        server.enqueue(ok())
        val loader = loader()
        repeat(3) { assertArrayEquals(picture, loader.imageData(preview)) }
        assertEquals(1, server.requestCount)
        assertEquals("Bearer tok", server.takeRequest().getHeader("Authorization"))
    }

    @Test
    fun a_new_launch_asks_with_the_etag_and_keeps_the_picture_on_304() = runBlocking {
        server.enqueue(ok())
        server.enqueue(MockResponse().setResponseCode(304))
        loader().imageData(preview)
        assertArrayEquals(picture, loader().imageData(preview))
        server.takeRequest()
        assertEquals("\"a\"", server.takeRequest().getHeader("If-None-Match"))
    }

    @Test
    fun a_replaced_picture_is_read_again() = runBlocking {
        server.enqueue(ok())
        server.enqueue(ok(byteArrayOf(9), "\"b\""))
        val loader = loader()
        loader.imageData(preview)
        assertArrayEquals(byteArrayOf(9), loader.imageData(preview.copy(capturedAt = "2026-04-01T07:00:00Z")))
    }

    @Test
    fun a_deleted_picture_is_dropped() {
        server.enqueue(ok())
        server.enqueue(MockResponse().setResponseCode(404))
        val cache = cache()
        runBlocking { loader(cache).imageData(preview) }
        assertThrows(GatewayException.NotFound::class.java) { runBlocking { loader(cache).imageData(preview) } }
        assertNull(cache.entry(DocumentPreviewCache.key(server.url("/").toString(), preview.url)))
        assertEquals(0, directory.listFiles()!!.size)
    }

    @Test
    fun the_kept_picture_serves_while_the_gateway_is_away() = runBlocking {
        server.enqueue(ok())
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.enqueue(MockResponse().setResponseCode(503))
        loader().imageData(preview)
        assertArrayEquals(picture, loader().imageData(preview))
        assertArrayEquals(picture, loader().imageData(preview))
    }

    @Test
    fun a_picture_on_another_origin_is_never_asked_for() {
        for (url in listOf("https://elsewhere.example.com/p.jpg", "//elsewhere.example.com/p.jpg", "")) {
            assertThrows(GatewayException.InvalidResponse::class.java) { runBlocking { loader().imageData(preview.copy(url = url)) } }
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun clearing_empties_the_disk_and_refuses_a_read_that_began_before() {
        val cache = cache()
        val before = cache.generation
        cache.store("k", DocumentPreviewCache.Entry(picture, "e"))
        assertNotNull(cache().entry("k"))
        cache.clear()
        cache.store("k", DocumentPreviewCache.Entry(picture, "e"), asOf = before)
        assertNull(cache.entry("k"))
        assertFalse(directory.exists())
    }

    @Test
    fun the_disk_keeps_the_most_recent_pictures_within_its_limit() {
        val cache = DocumentPreviewCache(directory, memoryLimit = 1, diskLimit = 8)
        for (key in listOf("a", "b", "c")) {
            cache.store(key, DocumentPreviewCache.Entry(picture, null))
            File(directory, "$key.img").setLastModified(1_000_000L + key[0].code * 10_000L)
        }
        cache.store("d", DocumentPreviewCache.Entry(picture, null))
        assertNull(cache.entry("a"))
        assertNull(cache.entry("b"))
        assertNotNull(cache.entry("c"))
        assertNotNull(cache.entry("d"))
    }
}
