// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/** The descriptions and older pictures against a scripted gateway. All values are invented. */
@OptIn(ExperimentalCoroutinesApi::class)
class PictureModelsViewModelTest {
    private val server = MockWebServer()
    private val asked = CopyOnWriteArrayList<String>()

    /** What each `METHOD /path` answers; anything else is a route the gateway does not have. */
    private val answers = mutableMapOf(
        "GET /admin/source-descriptors" to """{"items":[]}""",
        "GET /portal/source-meta.json" to "{}",
        "GET /admin/sources" to
            """{"items":[{"id":"gmail:a","type":"gmail","deviceId":"d1","resyncModes":["in-place"],"resyncContents":[{"content":"pictures","narrow":true}]}]}""",
    )

    /** What each `METHOD /path` answers with 409. */
    private val refusals = mutableMapOf<String, String>()

    @Before fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val route = "${request.method} ${request.path}"
                asked += route + request.body.readUtf8()
                refusals[route]?.let { return MockResponse().setResponseCode(409).setBody(it) }
                return answers[route]?.let { MockResponse().setBody(it) } ?: MockResponse().setResponseCode(404)
            }
        }
        server.start()
    }

    @After fun tearDown() {
        Dispatchers.resetMain()
        server.shutdown()
    }

    private val admin by lazy { AdminClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok")) }

    private fun viewModel(known: ImageCaptionsStatus? = null) = PictureModelsViewModel({ admin }, SourceCatalog(), known)

    private suspend fun PictureModelsViewModel.until(condition: (PictureModelsUi) -> Boolean) =
        withTimeout(10_000) { state.first(condition) }

    private fun older(state: String) =
        """{"olderPictures":[{"sourceId":"gmail:a","narrow":true,"state":"$state","seen":0,"added":0}]}"""

    @Test fun following_reads_both_and_a_gateway_without_them_shows_nothing() = runBlocking {
        answers["GET /admin/image-captions"] = """{"state":"describing","described":2,"images":5}"""
        answers["GET /admin/image-search"] = older("offered")
        val vm = viewModel()
        val following = launch { vm.follow() }
        val read = vm.until { !it.older.isNullOrEmpty() }
        assertEquals(5, read.captions?.images)
        assertTrue("descriptions being written are followed closely", read.underWay)
        following.cancel()

        answers.remove("GET /admin/image-captions")
        answers["GET /admin/image-search"] = """{"state":"ready"}"""
        val again = launch { vm.follow() }
        val older = vm.until { it.older == null }
        assertNull(older.captions)
        again.cancel()
    }

    @Test fun including_a_source_asks_for_its_pictures_in_place_and_reads_the_new_state() = runBlocking {
        answers["POST /admin/sources/gmail:a/resync"] = """{"ok":true,"mode":"in-place","content":"pictures","narrow":true}"""
        answers["GET /admin/image-search"] = older("waiting")
        val vm = viewModel()
        vm.includeOlder("gmail:a")
        val ui = vm.until { !it.older.isNullOrEmpty() && it.asking == null }
        assertTrue(ui.underWay)
        assertNull(ui.olderError)
        val posts = asked.filter { it.startsWith("POST") }
        assertEquals(1, posts.size)
        assertTrue(posts.single(), """"mode":"in-place"""" in posts.single() && """"content":"pictures"""" in posts.single())
    }

    @Test fun a_refused_stop_says_so_and_frees_the_button() = runBlocking {
        val vm = viewModel()
        vm.stopOlder("gmail:a")
        val ui = vm.until { it.olderError != null && it.asking == null }
        assertTrue(ui.olderError!!.text.isNotBlank())
        assertEquals("gmail:a", ui.olderError?.sourceId)
        assertNull("not said beside the descriptions", ui.captionsError)
        assertEquals(listOf("POST /admin/sources/gmail:a/content-passes/pictures/cancel{}"), asked.filter { it.startsWith("POST") })
    }

    @Test fun a_stop_puts_the_offer_back() = runBlocking {
        answers["POST /admin/sources/gmail:a/content-passes/pictures/cancel"] = """{"ok":true,"cancelled":true}"""
        answers["GET /admin/image-search"] = older("offered")
        val vm = viewModel()
        vm.stopOlder("gmail:a")
        val row = vm.until { !it.older.isNullOrEmpty() && it.asking == null }.older!!.single()
        assertTrue(row.startable)
        assertNull(vm.state.value.olderError)
    }

    @Test fun a_stop_the_gateway_refuses_is_explained_in_its_words() = runBlocking {
        val why = "gmail:a is being read again in full, which cannot be stopped part way"
        refusals["POST /admin/sources/gmail:a/content-passes/pictures/cancel"] = """{"code":"CONTENT_PASS_NOT_STOPPABLE","error":"$why"}"""
        val vm = viewModel()
        vm.stopOlder("gmail:a")
        assertEquals(why, vm.until { it.olderError != null && it.asking == null }.olderError?.text)
    }

    @Test fun existing_pictures_can_be_described_after_all() = runBlocking {
        answers["PATCH /admin/config"] = """{"ok":true}"""
        answers["GET /admin/image-captions"] = """{"state":"describing","described":0,"images":9,"describeExisting":true}"""
        val vm = viewModel(ImageCaptionsStatus("ready", images = 9, describeExisting = false))
        vm.describeExisting()
        vm.until { it.captions?.describeExisting == true && !it.changingCaptions }
        assertTrue(asked.any { it == """PATCH /admin/config{"inference":{"imageCaptions":{"describeExisting":true}}}""" })
    }

    @Test fun describing_all_again_starts_from_what_is_already_known() = runBlocking {
        answers["POST /admin/image-captions/redescribe"] = """{"state":"describing","described":0,"images":9}"""
        answers["GET /admin/image-captions"] = """{"state":"describing","described":0,"images":9}"""
        val vm = viewModel(ImageCaptionsStatus("ready", described = 9, images = 9))
        assertEquals(9, vm.state.value.captions?.described)
        vm.redescribeAll()
        val ui = vm.until { it.captions?.described == 0 && !it.changingCaptions }
        assertEquals(ImageCaptionsStatus.Phase.DESCRIBING, ui.captions?.phase)
    }

    @Test fun a_gateway_with_no_source_to_read_again_is_not_one_that_cannot() = runBlocking {
        answers["GET /admin/image-search"] = """{"state":"ready","olderPictures":[],"deletesCopies":true}"""
        val vm = viewModel()
        val following = launch { vm.follow() }
        assertEquals(emptyList<Any>(), vm.until { it.older != null }.older)
        following.cancel()
    }

    @Test fun only_the_failed_pictures_are_tried_again() = runBlocking {
        answers["POST /admin/image-captions/redescribe?only=failed"] = """{"state":"describing","described":7,"images":9,"waiting":2}"""
        answers["GET /admin/image-captions"] = """{"state":"describing","described":7,"images":9,"waiting":2}"""
        val vm = viewModel(ImageCaptionsStatus("ready", described = 7, images = 9, failed = 2, retriesFailed = true))
        vm.retryFailed()
        val ui = vm.until { it.captions?.waiting == 2 && !it.changingCaptions }
        assertNull(ui.captionsError)
        assertEquals(listOf("POST /admin/image-captions/redescribe?only=failed{}"), asked.filter { it.startsWith("POST") })
    }

    @Test fun a_refused_change_to_the_descriptions_is_said_beside_them() = runBlocking {
        val why = "No model describes pictures."
        refusals["POST /admin/image-captions/redescribe?only=failed"] = """{"error":"$why"}"""
        val vm = viewModel()
        vm.retryFailed()
        val ui = vm.until { it.captionsError != null && !it.changingCaptions }
        assertEquals(why, ui.captionsError)
        assertNull(ui.olderError)
    }

    private fun search(state: String, images: Int) =
        """{"state":"$state","sources":[{"sourceId":"photos:phone","images":$images,"bytes":9000}],"olderPictures":[],"deletesCopies":true}"""

    @Test fun copies_say_which_sources_a_device_sends() = runBlocking {
        answers["GET /admin/image-search"] = search("ready", 4)
        answers["GET /admin/sources"] = """{"items":[{"id":"gmail:a","type":"gmail"},{"id":"photos:phone","type":"photos","pushBased":true}]}"""
        val vm = viewModel()
        val following = launch { vm.follow() }
        val read = vm.until { it.copies != null }
        assertEquals(4, read.copies?.single()?.images)
        assertEquals(setOf("photos:phone"), read.sentByDevice)
        assertFalse(read.underWay)
        following.cancel()
    }

    @Test fun reading_all_pictures_again_is_said_until_it_is_done() = runBlocking {
        answers["GET /admin/image-search"] = search("indexing", 4)
        answers["POST /admin/image-search/reembed"] = """{"started":true}"""
        val vm = viewModel()
        vm.readAgain()
        val started = vm.until { it.copies != null && !it.changingCopies }
        assertEquals(PictureModelsUi.CopiesOutcome.ReadingAgain, started.copiesOutcome)
        assertTrue("followed closely", started.underWay)
        answers["GET /admin/image-search"] = search("ready", 4)
        val following = launch { vm.follow() }
        assertFalse(vm.until { it.copiesOutcome == null }.underWay)
        following.cancel()
    }

    @Test fun deleting_copies_says_how_many_went_and_reads_what_is_left() = runBlocking {
        answers["GET /admin/image-search"] = """{"state":"ready","sources":[]}"""
        answers["DELETE /admin/image-search/copies?sourceId=photos%3Aphone"] = """{"deleted":4}"""
        val vm = viewModel()
        vm.deleteCopies("photos:phone")
        val after = vm.until { it.copies != null && !it.changingCopies }
        assertEquals(PictureModelsUi.CopiesOutcome.Deleted(4), after.copiesOutcome)
        assertTrue(after.copies!!.isEmpty())
        assertEquals(1, asked.count { it.startsWith("DELETE") })
    }

    @Test fun a_refused_change_to_the_copies_says_so_and_frees_the_buttons() = runBlocking {
        refusals["POST /admin/image-search/reembed"] = """{"error":"Choose an image search model first."}"""
        val vm = viewModel()
        vm.readAgain()
        val refused = vm.until { it.copiesOutcome != null && !it.changingCopies }.copiesOutcome as PictureModelsUi.CopiesOutcome.Failed
        assertTrue(refused.text, "Choose an image search model first." in refused.text)
        assertFalse(refused.deleting)
    }
}
