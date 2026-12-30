// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.ResyncNotOffered
import dev.omnesis.android.transport.dto.ContentPass
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.PictureCopies
import dev.omnesis.android.transport.dto.ResyncContent
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** Describing pictures, and reading a source again for its pictures alone. */
class AdminClientPicturesTest {
    @get:Rule val gateway = AdminGatewayRule()

    private fun answer(body: String, code: Int = 200) = gateway.server.enqueue(MockResponse().setResponseCode(code).setBody(body))

    private fun listing(extra: String) = answer("""{"items":[{"id":"mail:a","type":"mail","deviceId":"one"$extra}]}""")

    @Test fun the_description_status_carries_who_receives_the_pictures() = runTest {
        answer("""{"state":"describing","described":4,"images":9,"model":"studio/vision","recipient":"api.northstar.example","describeExisting":false,"waiting":5,"failed":1,"sources":["mail:a","chat:b"]}""")
        val status = gateway.client.imageCaptions()
        assertEquals("/admin/image-captions", gateway.server.takeRequest().path)
        assertEquals(ImageCaptionsStatus.Phase.DESCRIBING, status.phase)
        assertEquals("api.northstar.example", status.recipient)
        assertFalse(status.describeExisting)
        assertEquals(listOf("mail:a", "chat:b"), status.sources)
    }

    @Test fun pictures_with_nothing_to_say_about_count_as_read() = runTest {
        answer("""{"state":"ready","described":40,"images":52,"nothing":12,"model":null,"describeExisting":true,"waiting":0,"failed":0}""")
        val status = gateway.client.imageCaptions()
        assertEquals(ImageCaptionsStatus.Phase.READY, status.phase)
        assertEquals(12, status.nothing)
        assertEquals(1f, status.share)
        assertEquals(null, status.model)
        assertEquals(null, status.recipient)
        assertTrue(status.sources.isEmpty())
    }

    @Test fun describing_all_again_is_a_post() = runTest {
        answer("""{"state":"describing","described":0,"images":9}""", code = 202)
        assertEquals(0, gateway.client.redescribeImages().described)
        val request = gateway.server.takeRequest()
        assertEquals("POST /admin/image-captions/redescribe", "${request.method} ${request.path}")
    }

    @Test fun the_choice_about_existing_pictures_changes_only_that_setting() = runTest {
        answer("""{"ok":true}""")
        gateway.client.setDescribeExisting(false)
        val request = gateway.server.takeRequest()
        assertEquals("PATCH /admin/config", "${request.method} ${request.path}")
        assertEquals("""{"inference":{"imageCaptions":{"describeExisting":false}}}""", request.body.readUtf8())
    }

    @Test fun a_model_and_the_choice_about_existing_pictures_are_saved_together() = runTest {
        answer("""{"ok":true}""")
        gateway.client.describeImagesWith("anthropic/claude-example", describeExisting = false)
        val request = gateway.server.takeRequest()
        assertEquals("PATCH /admin/config", "${request.method} ${request.path}")
        assertEquals(
            """{"inference":{"assignments":{"image-captioner":"anthropic/claude-example"},"imageCaptions":{"describeExisting":false}}}""",
            request.body.readUtf8(),
        )
    }

    @Test fun progress_counts_every_answer_and_only_the_pictures_asked_for() {
        val all = ImageCaptionsStatus("describing", described = 5, images = 10, nothing = 3, failed = 1, waiting = 1)
        assertEquals(10, all.total)
        assertEquals(0.9f, all.share)
        val newOnly = ImageCaptionsStatus("describing", described = 2, images = 1_204, describeExisting = false, waiting = 2)
        assertEquals(4, newOnly.total)
        assertEquals(0.5f, newOnly.share)
    }

    @Test fun older_pictures_come_from_image_search_and_are_unknown_to_an_older_gateway() = runTest {
        answer("""{"state":"ready","sources":[],"olderPictures":[{"sourceId":"mail:a","state":"failed","reason":"The service is offline."},{"state":"offered"}]}""")
        answer("""{"state":"ready","sources":[]}""")
        assertEquals(listOf("mail:a" to "The service is offline."), gateway.client.imageSearch().olderPictures?.map { it.sourceId to it.reason })
        assertNull(gateway.client.imageSearch().olderPictures)
        assertEquals("/admin/image-search", gateway.server.takeRequest().path)
    }

    @Test fun small_copies_come_by_source() = runTest {
        answer("""{"state":"indexing","sources":[{"sourceId":"mail:a","images":12,"bytes":34000},{"images":3}]}""")
        val read = gateway.client.imageSearch()
        assertEquals("indexing", read.state)
        assertFalse("a gateway that cannot delete them says nothing", read.deletesCopies)
        assertEquals(listOf(PictureCopies("mail:a", images = 12, bytes = 34_000)), read.sources)
    }

    @Test fun reading_all_pictures_again_is_a_post() = runTest {
        answer("""{"started":true}""", code = 202)
        gateway.client.readPicturesAgain()
        val request = gateway.server.takeRequest()
        assertEquals("POST /admin/image-search/reembed", "${request.method} ${request.path}")
    }

    @Test fun deleting_copies_names_the_one_source_and_answers_how_many() = runTest {
        answer("""{"deleted":7}""")
        assertEquals(7, gateway.client.deletePictureCopies("mail:maya@example.org"))
        val request = gateway.server.takeRequest()
        assertEquals("DELETE", request.method)
        assertEquals("/admin/image-search/copies", request.requestUrl?.encodedPath)
        assertEquals("mail:maya@example.org", request.requestUrl?.queryParameter("sourceId"))
    }

    @Test fun content_the_gateway_does_not_name_is_never_asked_for() = runTest {
        // An older gateway drops the content and reads the missing mode as a wipe.
        listing("")
        listing(""","resyncModes":["in-place","from-scratch"]""")
        listing(""","resyncModes":["in-place"],"resyncContents":[{"content":"pdfs"}]""")
        repeat(3) {
            val refused = runCatching { gateway.client.resyncSourceContent("mail:a", ResyncContent.PICTURES) }
            assertTrue(refused.exceptionOrNull() is ResyncNotOffered)
        }
        assertEquals(3, gateway.server.requestCount)
    }

    @Test fun content_is_always_read_again_in_place() = runTest {
        listing(""","resyncModes":["in-place","from-scratch"],"resyncContents":[{"content":"pictures","narrow":true}]""")
        answer("""{"mode":"in-place","content":"pictures","narrow":false,"deviceIds":["one"]}""")
        val outcome = gateway.client.resyncSourceContent("mail:a", ResyncContent.PICTURES)
        assertEquals(false, outcome.narrow)
        gateway.server.takeRequest()
        val request = gateway.server.takeRequest()
        assertEquals("/admin/sources/mail:a/resync", request.path)
        assertEquals("""{"mode":"in-place","content":"pictures"}""", request.body.readUtf8())
    }

    @Test fun one_device_of_a_shared_source_can_be_asked_and_another_source_s_device_cannot() = runTest {
        val shared = ""","members":["one","two"],"multiDeviceMode":"replicated","resyncModes":["in-place","from-scratch"],"resyncContents":[{"content":"pictures"}]"""
        listing(shared)
        answer("""{"mode":"in-place","content":"pictures"}""")
        listing(shared)
        gateway.client.resyncSourceContent("mail:a", ResyncContent.PICTURES, deviceId = "two")
        gateway.server.takeRequest()
        assertEquals("""{"mode":"in-place","deviceId":"two","content":"pictures"}""", gateway.server.takeRequest().body.readUtf8())
        val refused = runCatching { gateway.client.resyncSourceContent("mail:a", ResyncContent.PICTURES, deviceId = "three") }
        assertTrue(refused.exceptionOrNull() is ResyncNotOffered)
    }

    @Test fun stopping_names_the_content() = runTest {
        answer("{}")
        gateway.client.cancelContentPass("mail:a", ResyncContent.PICTURES)
        val request = gateway.server.takeRequest()
        assertEquals("POST /admin/sources/mail:a/content-passes/pictures/cancel", "${request.method} ${request.path}")
    }

    @Test fun only_the_failed_pictures_are_named_in_the_query() = runTest {
        answer("""{"state":"describing","described":7,"images":9,"waiting":2,"retriesFailed":true}""", code = 202)
        assertTrue(gateway.client.retryFailedDescriptions().retriesFailed)
        val request = gateway.server.takeRequest()
        assertEquals("POST /admin/image-captions/redescribe?only=failed", "${request.method} ${request.path}")
        answer("""{"state":"ready","failed":2}""")
        assertFalse(gateway.client.imageCaptions().retriesFailed)
    }

    @Test fun a_listing_says_which_readings_are_open() = runTest {
        listing(""","contentPasses":[{"content":"pdfs","state":"running","seen":3,"added":1},{"content":"pictures","state":"done"},{"content":"sounds","state":"running"}]""")
        listing(""","contentPasses":[{"content":"pictures","state":"failed","whole":true,"reason":"The service is offline."},{"content":"pdfs","state":"unheard-of"}]""")
        listing("")
        val open = List(3) { gateway.client.sources().single().openContentPasses() }
        assertEquals(mapOf(ResyncContent.PDFS to ContentPass("pdfs", "running", seen = 3, added = 1)), open[0])
        assertEquals(mapOf(ResyncContent.PICTURES to ContentPass("pictures", "failed", reason = "The service is offline.", whole = true)), open[1])
        assertTrue(open[2].isEmpty())
    }
}
