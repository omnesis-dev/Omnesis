// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.DocumentPreviewCache
import dev.omnesis.android.transport.DocumentPreviewLoader
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.GatewayClient
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.client.SearchClient
import dev.omnesis.android.transport.client.cancelContentPass
import dev.omnesis.android.transport.client.describeImagesWith
import dev.omnesis.android.transport.client.imageCaptions
import dev.omnesis.android.transport.client.modelPending
import dev.omnesis.android.transport.client.olderPictures
import dev.omnesis.android.transport.client.redescribeImages
import dev.omnesis.android.transport.client.resyncSourceContent
import dev.omnesis.android.transport.client.retryFailedDescriptions
import dev.omnesis.android.transport.dto.ContentPassState
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncContentNote
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Pictures from before the gateway kept small copies, and what a model says of them, against a
 * live gateway with Image Understanding on. `native-live-pictures.ts` scripts what each reading of the album brings.
 */
class PicturesLiveE2ETest {
    @get:Rule val cached = TemporaryFolder()

    private lateinit var live: LiveGateway
    private lateinit var admin: AdminClient
    private lateinit var search: SearchClient

    @Before
    fun setUp() = runBlocking<Unit> {
        live = LiveGateway.open()
        admin = AdminClient(live.http)
        search = SearchClient(live.http)
        admin.setLabFeature("imageUnderstanding", true)
    }

    private suspend fun older(sourceId: String): OlderPictures? = admin.imageSearch().olderPictures?.singleOrNull { it.sourceId == sourceId }

    private suspend fun olderOnce(sourceId: String, ready: (OlderPictures) -> Boolean): OlderPictures =
        eventually("$sourceId's older pictures", { older(sourceId) }) { it != null && ready(it) }!!

    private suspend fun include(sourceId: String) = admin.resyncSourceContent(sourceId, ResyncContent.PICTURES)

    private suspend fun found(text: String, title: String): String? =
        search.search(text).results.firstOrNull { it.title == title }?.documentId

    @Test
    fun olderPicturesAreFetchedDescribedAndFound() = runBlocking<Unit> {
        val album = live.fixture.albumSourceId
        val offered = olderOnce(album) { it.startable }
        assertEquals(ContentPassState.OFFERED, offered.passState)
        assertEquals(ResyncContentNote.MAY_MISS_EXPIRED, offered.note)
        val source = admin.sources().single { it.id == album }
        assertEquals(ResyncContentNote.MAY_MISS_EXPIRED, source.contentsToResync()[ResyncContent.PICTURES]?.note)

        // Stopped part way, it is offered again.
        val started = include(album)
        assertEquals(true, started.narrow)
        assertEquals(listOf(live.fixture.studyDeviceId), started.deviceIds)
        val running = olderOnce(album) { it.passState == ContentPassState.RUNNING }
        assertTrue(running.stoppable)
        assertEquals(1 to 1, running.seen to running.added)
        val listed = admin.sources().single { it.id == album }.openContentPasses().getValue(ResyncContent.PICTURES)
        assertEquals(Triple(ContentPassState.RUNNING, 1, false), Triple(listed.passState, listed.seen, listed.whole))
        admin.patchSource(album, enabled = false)
        assertTrue(olderOnce(album) { it.paused }.stoppable)
        admin.patchSource(album, enabled = true)
        assertFalse(olderOnce(album) { !it.paused }.startable)
        admin.cancelContentPass(album, ResyncContent.PICTURES)
        assertEquals(ContentPassState.OFFERED, olderOnce(album) { it.startable }.passState)

        // One could not be fetched, so it can be tried again; then nothing is left.
        include(album)
        val partly = olderOnce(album) { it.passState == ContentPassState.DONE }
        assertEquals(1, partly.failed)
        assertTrue(partly.startable)
        include(album)
        olderOnce(album) { it.passState == ContentPassState.DONE && it.failed == 0 && !it.startable }

        describeAndFind()
    }

    private suspend fun describeAndFind() {
        val off = admin.imageCaptions()
        assertEquals(ImageCaptionsStatus.Phase.OFF, off.phase)
        assertTrue(off.toString(), off.images >= 3)
        assertNull(found("turquoise kayak", "IMG_2041"))
        // A model that answers without looking is refused.
        failure<GatewayException> { admin.describeImagesWith("conversation/scripted-agent", describeExisting = true) }
        assertEquals(ImageCaptionsStatus.Phase.OFF, admin.imageCaptions().phase)

        admin.describeImagesWith("vision/scripted-vision", describeExisting = true)
        try {
            val described = allDescribed()
            assertEquals("vision/scripted-vision", described.model)
            val id = eventually("the described picture", { found("turquoise kayak", "IMG_2041") }) { it != null }!!
            val document = search.document(id)
            assertEquals("A turquoise kayak rests on a pebble shore.", document.caption?.text)
            assertEquals("scripted-vision", document.caption?.model)
            val summary = search.documentPictures(listOf(id), withDescriptions = true).getValue(id)
            assertEquals(document.caption?.text, summary.caption?.text)
            assertEquals(summary.preview, search.documentPictures(listOf(id)).getValue(id).preview)
            val picture = DocumentPreviewLoader(live.http, DocumentPreviewCache(cached.root)).imageData(summary.preview!!)
            assertTrue("IMG_2041" in picture.decodeToString())
            assertTrue(described.retriesFailed)
            // With no failed picture, trying those again describes none.
            assertEquals(described.described, admin.retryFailedDescriptions().described)
            assertEquals(0, admin.imageCaptions().waiting)
            admin.redescribeImages()
            allDescribed()
        } finally {
            admin.assignCapability(IMAGE_CAPTIONER_ROLE, null)
        }
        assertEquals(ImageCaptionsStatus.Phase.OFF, admin.imageCaptions().phase)
    }

    @Test
    fun theWorkWaitingForEachModelIsCounted() = runBlocking<Unit> {
        assertTrue("the gateway advertises modelPending", GatewayClient(live.http).status().modelPending)
        val roles = admin.modelPending().associateBy { it.role }
        assertEquals(setOf("embedder", "image-embedder", IMAGE_CAPTIONER_ROLE, "transcriber", "ocr"), roles.keys)
        assertEquals(ModelPending.Phase.OFF, roles.getValue(IMAGE_CAPTIONER_ROLE).phase)
        assertEquals(ModelPending.Counted.PICTURE, roles.getValue(IMAGE_CAPTIONER_ROLE).counted)
    }

    private suspend fun allDescribed(): ImageCaptionsStatus =
        eventually("every picture to be described", { admin.imageCaptions() }) {
            it.phase == ImageCaptionsStatus.Phase.READY && it.described == it.images
        }

    @Test
    fun aSourceReadWholeForItsPicturesIsNotStopped() = runBlocking<Unit> {
        val scans = live.fixture.scansSourceId
        val offer = admin.sources().single { it.id == scans }.contentsToResync()[ResyncContent.PICTURES]
        assertEquals(false, offer?.narrow)
        assertEquals(false, include(scans).narrow)
        val waiting = olderOnce(scans) { it.passState?.underWay == true }
        assertFalse(waiting.stoppable)
        val refused = failure<GatewayException.ServerError> { admin.cancelContentPass(scans, ResyncContent.PICTURES) }
        assertEquals(409, refused.status)
        assertEquals("CONTENT_PASS_NOT_STOPPABLE", refused.code)
        assertTrue(older(scans)!!.passState!!.underWay)
    }
}
