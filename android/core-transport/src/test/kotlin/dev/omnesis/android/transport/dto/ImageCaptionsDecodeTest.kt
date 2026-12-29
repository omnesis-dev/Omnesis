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
        assertEquals("a gateway that does not say describes nothing again", 0, status.again)
        assertEquals(7, decode<StatusSnapshot>("""{"imageCaptions":{"state":"describing","waiting":9,"again":7}}""").imageCaptions?.again)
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
        val contents = """"resyncContents":[{"content":"pdfs","narrow":true,"note":"may-miss-expired"},{"content":"hologram"},{"content":"pictures","narrow":false}]"""
        val offered = source(""","resyncModes":["in-place","from-scratch"],$contents""")
        val contentsRead = offered.contentsToResync()
        assertEquals(listOf(ResyncContent.PICTURES to false, ResyncContent.PDFS to true), contentsRead.map { (kind, offer) -> kind to offer.narrow })
        assertEquals(ResyncContentNote.MAY_MISS_EXPIRED, contentsRead[ResyncContent.PDFS]?.note)
        assertTrue(source(""","resyncModes":["in-place"]""").contentsToResync().isEmpty())
        assertTrue("never without in place", source(""","resyncModes":["from-scratch"],$contents""").contentsToResync().isEmpty())
        assertTrue(source("").contentsToResync().isEmpty())
    }

    @Test fun `older pictures read each state, and an unknown one offers nothing`() {
        val rows = decode<ImageSearchAdmin>(
            """{"state":"ready","olderPictures":[{"sourceId":"a","state":"offered","narrow":true},{"sourceId":"b","state":"running","seen":9,"added":2,"note":"whole-source"},{"sourceId":"c","state":"resting"}]}""",
        ).olderPictures!!
        assertEquals(listOf(ContentPassState.OFFERED, ContentPassState.RUNNING, null), rows.map { it.passState })
        assertTrue(rows[1].passState!!.underWay)
        assertFalse(rows[0].passState!!.underWay)
        assertEquals(ResyncContentNote.WHOLE_SOURCE, rows[1].note)
        assertNull(decode<ImageSearchAdmin>("""{"state":"off"}""").olderPictures)
    }

    @Test fun `what can be done about older pictures follows how they are read and how it ended`() {
        fun row(json: String) = decode<OlderPictures>("""{"sourceId":"a",$json}""")
        assertTrue(row(""""state":"running","narrow":true""").stoppable)
        assertFalse("a source read whole goes on", row(""""state":"waiting","narrow":false""").stoppable)
        assertFalse(row(""""state":"offered","narrow":true""").stoppable)
        for (state in listOf("offered", "failed")) assertTrue(state, row(""""state":"$state"""").startable)
        assertFalse(row(""""state":"done","added":4""").startable)
        val missed = row(""""state":"done","failed":2,"paused":true""")
        assertTrue("what could not be fetched can be tried again", missed.startable)
        assertEquals(2, missed.failed)
        assertTrue(missed.paused)
        assertFalse(row(""""state":"resting","failed":2""").startable)
    }

    @Test fun `pictures gone for good are not worth another try`() {
        fun row(json: String) = decode<OlderPictures>("""{"sourceId":"a",$json}""")
        assertEquals("a gateway that does not say knows of none", 2, row(""""state":"done","failed":2""").missed)
        val some = row(""""state":"done","failed":5,"gone":3""")
        assertEquals(2, some.missed)
        assertTrue(some.startable)
        assertFalse(row(""""state":"done","failed":3,"gone":3""").startable)
        assertTrue("one that stopped early goes on", row(""""state":"failed","failed":3,"gone":3""").startable)
        val passes = source(""","contentPasses":[{"content":"pdfs","state":"failed","failed":4,"gone":1},{"content":"pictures","state":"failed","failed":4}]""").contentPasses
        assertEquals(listOf(3 to 1, 4 to 0), passes.map { it.missed to it.gone })
    }

    @Test fun `the work on pictures is in whole percent, rounded down`() {
        val status = decode<StatusSnapshot>(
            """{"imageSearch":{"state":"indexing","images":1000,"embedded":990,"failed":9},"imageCaptions":{"state":"describing","images":900,"described":1,"nothing":1,"failed":1,"waiting":6}}""",
        )
        assertEquals(99, status.imageSearch?.percent)
        assertEquals(33, status.imageCaptions?.percent)
        assertEquals("an older gateway leaves out what waits", 50, decode<StatusSnapshot>("""{"imageCaptions":{"state":"describing","images":10,"described":5}}""").imageCaptions?.percent)
        assertEquals(0, decode<StatusSnapshot>("""{"imageSearch":{"state":"indexing"}}""").imageSearch?.percent)
    }
}
