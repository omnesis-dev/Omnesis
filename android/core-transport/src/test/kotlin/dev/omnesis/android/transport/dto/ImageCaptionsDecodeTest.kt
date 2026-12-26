// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Descriptions, linked documents' pictures and content passes, from gateways that send them and gateways that do not. */
class ImageCaptionsDecodeTest {
    private inline fun <reified T> decode(json: String): T = OmnesisJson.decodeFromString(json)

    private fun document(extra: String) = decode<DocumentDetail>(
        """{"id":"d1","provider_id":"google-photos","source_id":"photos:local","external_id":"41","title":"Harbour","source_created_at":"2026-03-04T07:00:00Z"$extra}""",
    )

    @Test fun `a document carries its description apart from its text`() {
        val doc = document(""","content":"","caption":{"text":"Three boats at dusk.","model":"local/vision-1","createdAt":"2026-03-05T07:00:00Z"}""")
        assertEquals("Three boats at dusk.", doc.caption?.text)
        assertEquals("local/vision-1", doc.caption?.model)
        assertEquals("", doc.content)
    }

    @Test fun `no description, an empty one and an unreadable one are all absent`() {
        assertNull(document("").caption)
        for (bad in listOf("null", "4", "{}", """{"text":"  ","model":"m"}""", """{"text":["a"]}""")) {
            assertNull(bad, document(""","caption":$bad""").caption)
        }
    }

    @Test fun `linked and similar documents carry a picture when the gateway names one`() {
        val picture = """"preview":{"url":"/documents/d2/preview","width":3,"height":2}"""
        val refs = decode<DocumentRefs>(
            """{"outbound":[{"linkType":"url","targetDocId":"d2",$picture},{"linkType":"url"}],"inbound":[{"sourceDocId":"d3","linkType":"url",$picture},{"sourceDocId":"d4","linkType":"url"}]}""",
        )
        assertEquals(listOf("/documents/d2/preview", null), refs.outbound.map { it.preview?.url })
        assertEquals(listOf("/documents/d2/preview", null), refs.inbound.map { it.preview?.url })
        val similar = decode<DocumentNearDupes>("""{"edges":[{"otherDocId":"d2",$picture},{"otherDocId":"d5","preview":false}]}""")
        assertEquals(listOf("/documents/d2/preview", null), similar.edges.map { it.preview?.url })
    }

    @Test fun `the description status decodes each state, and its absence says the gateway cannot`() {
        val status = decode<StatusSnapshot>("""{"imageCaptions":{"state":"describing","described":40,"images":120}}""").imageCaptions!!
        assertEquals(ImageCaptionsStatus.Phase.DESCRIBING, status.phase)
        assertEquals(40 to 120, status.described to status.images)
        val phases = mapOf(
            "off" to ImageCaptionsStatus.Phase.OFF,
            "ready" to ImageCaptionsStatus.Phase.READY,
            "unavailable" to ImageCaptionsStatus.Phase.UNAVAILABLE,
            "resting" to ImageCaptionsStatus.Phase.UNKNOWN,
        )
        for ((state, phase) in phases) {
            assertEquals(phase, decode<StatusSnapshot>("""{"imageCaptions":{"state":"$state"}}""").imageCaptions?.phase)
        }
        for (json in listOf("{}", """{"imageCaptions":null}""", """{"imageCaptions":{"images":"many"}}""")) {
            assertNull(json, decode<StatusSnapshot>(json).imageCaptions)
        }
    }

    private fun source(extra: String) = decode<SourceRecord>("""{"id":"mail:a","type":"mail"$extra}""")

    @Test fun `only content the listing names can be read again on its own`() {
        val contents = """"resyncContents":[{"content":"pdfs","narrow":true},{"content":"hologram"},{"content":"pictures","narrow":false}]"""
        val offered = source(""","resyncModes":["in-place","from-scratch"],$contents""")
        assertEquals(listOf(ResyncContent.PICTURES to false, ResyncContent.PDFS to true), offered.contentsToResync().toList())
        assertTrue(source(""","resyncModes":["in-place"]""").contentsToResync().isEmpty())
        assertTrue("never without in place", source(""","resyncModes":["from-scratch"],$contents""").contentsToResync().isEmpty())
        assertTrue(source("").contentsToResync().isEmpty())
    }

    @Test fun `older pictures read each state, and an unknown one offers nothing`() {
        val rows = decode<ImageSearchAdmin>(
            """{"state":"ready","olderPictures":[{"sourceId":"a","state":"offered","narrow":true},{"sourceId":"b","state":"running","seen":9,"added":2,"note":"whole-source"},{"sourceId":"c","state":"resting"}]}""",
        ).olderPictures
        assertEquals(listOf(ContentPassState.OFFERED, ContentPassState.RUNNING, null), rows.map { it.passState })
        assertTrue(rows[1].passState!!.underWay)
        assertFalse(rows[0].passState!!.underWay)
        assertEquals(OlderPictures.NOTE_WHOLE_SOURCE, rows[1].note)
        assertTrue(decode<ImageSearchAdmin>("""{"state":"off"}""").olderPictures.isEmpty())
    }
}
