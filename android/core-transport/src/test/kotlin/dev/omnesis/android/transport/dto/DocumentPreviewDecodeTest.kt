// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The picture fields a gateway may or may not send: present, absent, and unreadable. */
class DocumentPreviewDecodeTest {
    private val preview =
        """{"url":"/documents/doc-1/preview","contentType":"image/jpeg","width":768,"height":512,"capturedAt":"2026-03-04T07:00:00Z"}"""

    private inline fun <reified T> decode(json: String): T = OmnesisJson.decodeFromString(json)

    private fun hit(extra: String) = decode<SearchResultItem>(
        """{"documentId":"doc-1","sourceId":"photos:local","documentType":"photo","title":"Harbour at dusk","sourceCreatedAt":"2026-03-04T07:00:00Z","chunkText":"","score":0.5$extra}""",
    )

    @Test fun `a search result carries its picture, its badge and its image rank`() {
        val item = hit(""","preview":$preview,"imageMatch":true,"scoreBreakdown":{"imageRank":2,"imageStrength":0.418,"temporalRank":3,"finalScore":0.5}""")
        assertEquals("/documents/doc-1/preview", item.preview?.url)
        assertEquals(1.5f, item.preview?.aspectRatio)
        assertTrue(item.imageMatch)
        assertEquals(2, item.scoreBreakdown?.imageRank)
        assertEquals(0.418, item.scoreBreakdown?.imageStrength)
        assertEquals(3, item.scoreBreakdown?.temporalRank)
    }

    @Test fun `a result from a gateway without pictures decodes as before`() {
        val item = hit("")
        assertNull(item.preview)
        assertFalse(item.imageMatch)
    }

    @Test fun `an unreadable picture costs the picture and not the result`() {
        for (bad in listOf("null", "3", "\"x\"", "{}", """{"url":""}""", """{"url":"/a","width":"wide"}""")) {
            val item = hit(""","preview":$bad""")
            assertNull("preview $bad", item.preview)
            assertEquals("doc-1", item.documentId)
        }
    }

    @Test fun `a picture without a size has no aspect ratio`() {
        assertNull(hit(""","preview":{"url":"/a"}""").preview?.aspectRatio)
    }

    @Test fun `the image search status decodes each state`() {
        val status = decode<StatusSnapshot>(
            """{"imageSearch":{"state":"indexing","model":"vision/embed-1","remote":true,"recipient":"api.northstar.example","images":1200,"embedded":640,"failed":3,"bytes":99,"servingPrevious":true}}""",
        ).imageSearch!!
        assertEquals(ImageSearchStatus.Phase.INDEXING, status.phase)
        assertEquals(640, status.embedded)
        assertTrue(status.remote)
        assertEquals("api.northstar.example", status.recipient)
        assertNull(decode<StatusSnapshot>("""{"imageSearch":{"state":"ready","remote":true}}""").imageSearch?.recipient)
        assertTrue(status.servingPrevious)
        val phases = mapOf(
            "off" to ImageSearchStatus.Phase.OFF,
            "ready" to ImageSearchStatus.Phase.READY,
            "unavailable" to ImageSearchStatus.Phase.UNAVAILABLE,
            "resting" to ImageSearchStatus.Phase.UNKNOWN,
        )
        for ((state, phase) in phases) {
            assertEquals(phase, decode<StatusSnapshot>("""{"imageSearch":{"state":"$state","model":null}}""").imageSearch?.phase)
        }
    }

    @Test fun `no or unreadable image search status is absent, and the rest of the status survives`() {
        for (json in listOf("{}", """{"imageSearch":null}""", """{"imageSearch":true}""", """{"imageSearch":{"images":"many"}}""")) {
            assertNull(json, decode<StatusSnapshot>(json).imageSearch)
        }
        assertTrue(decode<StatusSnapshot>("""{"imageSearch":[],"developer":true}""").developer)
    }
}
